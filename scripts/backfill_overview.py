# -*- coding: utf-8 -*-
"""按条目已有的 TMDB / Bangumi ID 回填「简介」字段。

与 backfill.py 的区别：不搜索候选，直接用条目上已记录的外部 ID 拉取详情，
只把 overview 填进空白简介；已有简介的条目默认跳过（--overwrite 可覆盖）。
每次应用都走服务端自动补全接口，带快照可撤回。

用法：
    python scripts/backfill_overview.py --dry-run                       # 只看会处理哪些条目
    python scripts/backfill_overview.py --base https://你的站点 --token xxx --allow-remote --proxy http://127.0.0.1:7890
    python scripts/backfill_overview.py --undo data/overview_report.json --allow-remote --proxy http://127.0.0.1:7890

说明：
- 只处理已有 tmdb_id / bgm_id 的条目；没有外部 ID 的留给 backfill.py 搜索匹配
- 数据源按条目自身判断：有 bgm_id 走 Bangumi，否则用 tmdb_id；kind 按类别推导
- 对非本地站点写入或撤回都需 --allow-remote；国内访问可用 --proxy 指定代理
"""
import argparse
import json
import os
import sys
import tempfile
import time

from common import api, fetch_all_items, install_proxy, is_local, load_token

BASE = 'http://localhost:5173'


def check_target(base, allow_remote):
    print(f'目标环境：{base}')
    if not is_local(base) and not allow_remote:
        print('拒绝执行：非本地写入须显式加 --allow-remote', file=sys.stderr)
        sys.exit(2)


def api_safe(*args, **kwargs):
    """单条请求失败（网络抖动/网关 HTML）不中断整批。"""
    try:
        return api(*args, **kwargs)
    except RuntimeError as e:
        return 0, {'error': str(e)}


def save_report(report, path):
    temporary = path + '.tmp'
    with open(temporary, 'w', encoding='utf-8') as stream:
        json.dump(report, stream, ensure_ascii=False, indent=1)
    os.replace(temporary, path)


def item_source(it, tmdb_kinds=None):
    """根据条目自身信息决定 (source, kind, external_id)；无外部 ID 返回 None。"""
    bgm = it.get('bgm_id')
    if bgm:
        return 'bangumi', None, str(bgm)
    tmdb = it.get('tmdb_id')
    if tmdb:
        kind = (tmdb_kinds or {}).get(it.get('category'))
        return 'tmdb', kind, str(tmdb)
    return None


def main():
    parser = argparse.ArgumentParser(description='按现有外部 ID 回填条目简介')
    parser.add_argument('--base', default=None, help='站点地址（默认本地 dev；--undo 时默认用报告里的地址）')
    parser.add_argument('--token', default=None, help='API_TOKEN（默认读 .dev.vars）')
    parser.add_argument('--limit', type=int, default=0, help='最多处理多少条（0=不限）')
    parser.add_argument('--delay', type=float, default=0.5, help='每条之间的间隔秒数')
    parser.add_argument('--overwrite', action='store_true', help='覆盖已有简介（默认只填空位）')
    parser.add_argument('--dry-run', action='store_true', help='只列出待处理条目，不写入')
    parser.add_argument('--undo', metavar='REPORT', help='按报告撤回一次回填')
    parser.add_argument('--allow-remote', action='store_true', help='允许对非本地地址写入')
    parser.add_argument('--proxy', default=None, help='HTTP 代理（如 http://127.0.0.1:<端口>）')
    args = parser.parse_args()

    install_proxy(args.proxy)
    token = args.token or load_token()
    if not token:
        print('找不到 API_TOKEN：请加 --token 或确认 .dev.vars 存在', file=sys.stderr)
        sys.exit(1)

    # 撤回模式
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
            args.base = explicit_base or BASE
        check_target(args.base, args.allow_remote)

        entries = [e for e in report.get('applied', []) if isinstance(e.get('log_id'), int)]
        print(f'按报告撤回 {len(entries)} 条...')
        ok, failed = 0, 0
        for e in reversed(entries):
            st, d = api_safe(args.base, token, '/api/autofill/undo', 'POST', {'log_id': e['log_id']})
            if st == 200 and d.get('restored'):
                ok += 1
                print(f'  ✓ {e["title"]}')
            else:
                failed += 1
                print(f'  ✗ {e["title"]}: {d.get("error") or d.get("skipped")}')
            time.sleep(0.2)
        print(f'撤回完成 {ok}/{len(entries)}，失败 {failed}')
        if failed:
            sys.exit(1)
        return

    args.base = (args.base or BASE).rstrip('/')
    check_target(args.base, args.allow_remote)

    settings_status, settings = api_safe(args.base, token, '/api/settings')
    if settings_status != 200 or not isinstance(settings, dict):
        print(f'类别配置获取失败：{settings.get("error", settings_status) if isinstance(settings, dict) else settings_status}', file=sys.stderr)
        sys.exit(1)
    tmdb_kinds = {
        category.get('id'): category.get('tmdbKind')
        for category in settings.get('categories', [])
        if category.get('id') and category.get('tmdbKind') in ('movie', 'tv')
    }

    try:
        items = fetch_all_items(args.base, token)
    except RuntimeError as e:
        print(e, file=sys.stderr)
        sys.exit(1)

    pending = []
    for it in items:
        if it.get('overview') and not args.overwrite:
            continue
        src = item_source(it, tmdb_kinds)
        if src:
            pending.append((it, src))

    if args.limit:
        pending = pending[: args.limit]

    print(f'待处理 {len(pending)} 条（已有 TMDB/Bangumi ID'
          + ('，含覆盖' if args.overwrite else '，简介为空') + '）')
    by_source = {}
    for _, (source, _, _) in pending:
        by_source[source] = by_source.get(source, 0) + 1
    if by_source:
        print('按数据源：' + '，'.join(f'{k} {v} 条' for k, v in sorted(by_source.items())))

    if args.dry_run:
        for it, (source, kind, eid) in pending[:20]:
            label = f'{source}' + (f'/{kind}' if kind else '')
            print(f'  {it["title"]}（{label} {eid}）')
        if len(pending) > 20:
            print(f'  ... 还有 {len(pending) - 20} 条')
        return

    report = {
        'generated_at': time.strftime('%Y-%m-%dT%H:%M:%S'),
        'base': args.base,
        'applied': [],
        'errors': [],
    }
    os.makedirs('data', exist_ok=True)
    fd, out = tempfile.mkstemp(
        prefix=f'overview_report_{time.strftime("%Y%m%d%H%M%S")}_', suffix='.json', dir='data'
    )
    os.close(fd)
    save_report(report, out)
    print(f'报告：{out}')

    ok, fail = 0, 0
    for idx, (it, (source, kind, eid)) in enumerate(pending, 1):
        body = {
            'item_id': it['id'],
            'source': source,
            'external_id': eid,
            'fields': ['overview'],
            'overwrite': args.overwrite,
        }
        if kind:
            body['kind'] = kind
        st, d = api_safe(args.base, token, '/api/autofill/apply', 'POST', body)
        if st == 200 and 'overview' in (d.get('applied') or {}):
            log_id = d.get('logId')
            report['applied'].append({'item_id': it['id'], 'title': it['title'], 'log_id': log_id})
            ok += 1
            print(f'[{idx}/{len(pending)}] ✓ {it["title"]}')
        else:
            fail += 1
            err = d.get('error') if isinstance(d, dict) else d
            report['errors'].append({'item_id': it['id'], 'title': it['title'], 'error': err})
            print(f'[{idx}/{len(pending)}] ✗ {it["title"]}: {err}')
        save_report(report, out)
        time.sleep(args.delay)

    save_report(report, out)
    print(f'\n完成：成功 {ok} 条，失败 {fail} 条。报告：{out}')
    print(f'撤回：python scripts/backfill_overview.py --undo "{out}"'
          + ('' if is_local(args.base) else ' --allow-remote --proxy ...'))
    if fail:
        sys.exit(1)


if __name__ == '__main__':
    main()
