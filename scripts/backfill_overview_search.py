# -*- coding: utf-8 -*-
"""对没有外部 ID 的条目，按「标题 + 年份」搜索 TMDB / Bangumi 匹配后回填「简介」。

只接受标题归一化一致、且年份一致（条目有年份时）的唯一候选，避免误填；
匹配不唯一或搜不到的记入 manual_review 供人工核对。只填简介空位，带快照可撤回。

用法：
    python scripts/backfill_overview_search.py --dry-run --limit 30           # 看前 30 条的匹配情况
    python scripts/backfill_overview_search.py --limit 200 --base https://你的站点 --token xxx --allow-remote --proxy http://127.0.0.1:7890
    python scripts/backfill_overview_search.py --undo data/overview_search_report_xxx.json --allow-remote --proxy ...

说明：
- 只处理「简介为空且没有 tmdb_id / bgm_id」的条目；有外部 ID 的用 backfill_overview.py
- 数据源按条目类别能力自动推导（影视 TMDB / 书漫 Bangumi）
- 每次应用都走服务端自动补全接口，带快照；apply 会顺带写入匹配到的外部 ID
- 对非本地站点写入或撤回都需 --allow-remote
"""
import argparse
import json
import os
import sys
import tempfile
import time

from common import api, fetch_all_items, install_proxy, is_local, load_token
from backfill import title_variants, normalize_title, api_safe, check_target, save_report


def match_unique(cands, title, year):
    """标题归一化一致 + 年份一致（有年份时）的唯一候选，按 externalId 去重。"""
    want = normalize_title(title)
    exact = [c for c in cands if normalize_title(c.get('title', '')) == want]
    if year:
        exact = [c for c in exact if (c.get('seasonYear') or c.get('year')) == year]
    return list({c['externalId']: c for c in exact}.values())


def find_candidate(base, token, it, delay):
    """返回 (source, candidate)；搜不到或不唯一返回 (None, None)。"""
    title = it['title']
    year = it.get('year')
    all_seen = []

    # 第一次：用条目自身标题，服务端按类别能力选源、按标题里的季号处理
    st, d = api_safe(base, token, '/api/autofill/preview', 'POST', {'item_id': it['id']})
    if st == 200:
        all_seen = d.get('candidates', [])
        uniq = match_unique(all_seen, title, year)
        if len(uniq) == 1:
            return d['source'], uniq[0]
        if len(uniq) > 1:
            return None, ('ambiguous', all_seen)

    # 变体兜底：只试 1 次最干净的主标题（去季号/空格/括号说明）。
    # 服务端 preview 对分季候选会额外打 TMDB 接口，变体多会明显拖慢整批。
    variants = title_variants(title)[1:3]
    for index, v in enumerate(variants):
        if index or delay:
            time.sleep(delay)
        body = {'item_id': it['id'], 'query': v}
        if year:
            body['year'] = year  # 显式带年份，避免被条目自身年份过滤影响
        for attempt in range(3):
            st, d = api_safe(base, token, '/api/autofill/preview', 'POST', body)
            if st != 429:
                break
            time.sleep(max(delay, min(2 ** attempt, 8)))
        if st != 200:
            continue
        cands = d.get('candidates', [])
        all_seen.extend(cands)
        uniq = match_unique(cands, title, year)
        if len(uniq) == 1:
            return d['source'], uniq[0]
    if all_seen:
        return None, ('no_unique', all_seen[:8])
    return None, None


def main():
    parser = argparse.ArgumentParser(description='搜索匹配回填没有外部 ID 的条目简介')
    parser.add_argument('--base', default=None, help='站点地址（默认本地 dev；--undo 时用报告里的）')
    parser.add_argument('--token', default=None, help='API_TOKEN（默认读 .dev.vars）')
    parser.add_argument('--limit', type=int, default=0, help='最多处理多少条（0=不限）')
    parser.add_argument('--category', default=None, help='只处理某个类别 id（如 series / anime / novel）')
    parser.add_argument('--delay', type=float, default=0.5, help='每条之间的间隔秒数')
    parser.add_argument('--dry-run', action='store_true', help='只搜索匹配，不写入')
    parser.add_argument('--undo', metavar='REPORT', help='按报告撤回一次回填')
    parser.add_argument('--allow-remote', action='store_true', help='允许对非本地地址写入')
    parser.add_argument('--proxy', default=None, help='HTTP 代理')
    args = parser.parse_args()

    install_proxy(args.proxy)
    token = args.token or load_token()
    if not token:
        print('找不到 API_TOKEN：请加 --token 或确认 .dev.vars 存在', file=sys.stderr)
        sys.exit(1)

    if args.undo:
        report = json.load(open(args.undo, encoding='utf-8'))
        report_base = (report.get('base') or '').rstrip('/')
        explicit_base = (args.base or '').rstrip('/')
        if report_base:
            if explicit_base and explicit_base != report_base:
                print(f'报告生成于 {report_base}，与 --base {explicit_base} 不一致，拒绝撤回', file=sys.stderr)
                sys.exit(2)
            args.base = report_base
        else:
            args.base = explicit_base or 'http://localhost:5173'
        check_target(args.base, args.allow_remote)
        entries = [e for e in report.get('applied', []) if isinstance(e.get('log_id'), int)]
        print(f'按报告撤回 {len(entries)} 条...')
        ok, failed = 0, 0
        for e in reversed(entries):
            st, d = api_safe(args.base, token, '/api/autofill/undo', 'POST', {'log_id': e['log_id']})
            if st == 200 and d.get('restored'):
                ok += 1
            else:
                failed += 1
                print(f'  ✗ {e["title"]}: {d.get("error") or d.get("skipped")}')
            time.sleep(0.2)
        print(f'撤回完成 {ok}/{len(entries)}，失败 {failed}')
        if failed:
            sys.exit(1)
        return

    args.base = (args.base or 'http://localhost:5173').rstrip('/')
    check_target(args.base, args.allow_remote)

    try:
        items = fetch_all_items(args.base, token, category=args.category)
    except RuntimeError as e:
        print(e, file=sys.stderr)
        sys.exit(1)

    pending = [
        it for it in items
        if not it.get('overview') and not it.get('tmdb_id') and not it.get('bgm_id')
        and (not args.category or it.get('category') == args.category)
    ]
    total_pending = len(pending)
    if args.limit:
        pending = pending[: args.limit]
    scope = f'类别 {args.category} · ' if args.category else ''
    print(f'待处理 {len(pending)} 条（{scope}简介为空且无外部 ID，该范围总计 {total_pending} 条）')

    report = {
        'generated_at': time.strftime('%Y-%m-%dT%H:%M:%S'),
        'base': args.base,
        'applied': [],
        'manual_review': [],
        'errors': [],
    }
    if not args.dry_run:
        os.makedirs('data', exist_ok=True)
        fd, out = tempfile.mkstemp(
            prefix='overview_search_report_' + time.strftime('%Y%m%d%H%M%S') + '_',
            suffix='.json', dir='data'
        )
        os.close(fd)
        save_report(report, out)
        print(f'报告：{out}')
    else:
        out = None

    checkpoint_count = 0

    def checkpoint(force=False):
        nonlocal checkpoint_count
        if not out:
            return
        checkpoint_count += 1
        if force or checkpoint_count >= 10:
            save_report(report, out)
            checkpoint_count = 0

    ok, ambiguous, no_unique, fail = 0, 0, 0, 0
    for idx, it in enumerate(pending, 1):
        source, cand = find_candidate(args.base, token, it, args.delay)
        if source is None and cand is not None:
            kind, cands = cand
            if kind == 'ambiguous':
                ambiguous += 1
                report['manual_review'].append({
                    'item_id': it['id'], 'title': it['title'], 'reason': '多个同名候选',
                    'candidates': cands,
                })
            else:
                no_unique += 1
                report['manual_review'].append({
                    'item_id': it['id'], 'title': it['title'], 'reason': '无唯一匹配',
                    'candidates': cands,
                })
            print(f'[{idx}/{len(pending)}] ? {it["title"]}（{cand[0]}）')
            if out:
                checkpoint()
            continue
        if source is None:
            no_unique += 1
            print(f'[{idx}/{len(pending)}] - {it["title"]}（无候选）')
            if out:
                checkpoint()
            continue

        if args.dry_run:
            ok += 1
            print(f'[{idx}/{len(pending)}] 可填 {it["title"]} ← {cand["title"]}（{source}）')
            continue

        body = {
            'item_id': it['id'],
            'source': source,
            'external_id': cand['externalId'],
            'fields': ['overview'],
            'required_fields': ['overview'],
            'overwrite': False,
        }
        if cand.get('kind'):
            body['kind'] = cand['kind']
        if cand.get('seasonNumber') is not None:
            body['season'] = cand['seasonNumber']
        st, d = api_safe(args.base, token, '/api/autofill/apply', 'POST', body)
        if st == 200 and 'overview' in (d.get('applied') or {}):
            ok += 1
            report['applied'].append({
                'item_id': it['id'], 'title': it['title'],
                'matched': cand['title'], 'log_id': d.get('logId'),
            })
            print(f'[{idx}/{len(pending)}] ✓ {it["title"]} ← {cand["title"]}')
        else:
            fail += 1
            err = d.get('error') if isinstance(d, dict) else d
            report['errors'].append({'item_id': it['id'], 'title': it['title'], 'error': err})
            print(f'[{idx}/{len(pending)}] ✗ {it["title"]}: {err}')
        checkpoint()
        time.sleep(args.delay)

    if out:
        checkpoint(force=True)
    mode = '试运行' if args.dry_run else '完成'
    print(f'\n{mode}：可填/成功 {ok}，多个候选 {ambiguous}，无唯一匹配 {no_unique}，失败 {fail}')
    if out:
        print(f'报告：{out}')
        print(f'撤回：python scripts/backfill_overview_search.py --undo "{out}"'
              + ('' if is_local(args.base) else ' --allow-remote --proxy ...'))


if __name__ == '__main__':
    main()
