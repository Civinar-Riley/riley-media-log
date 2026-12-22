/** 标题里的季号：第（01）季 / 第1季 / 第一季 / Season 2
 *  不匹配裸 S02：容易把「Galaxy S23」这类型号当成季号 */
const SEASON_RE =
  /(?:第\s*[（(]?\s*(\d{1,3}|[零〇一二两三四五六七八九十百]+)\s*[）)]?\s*季)|(?:\bseason\s*(\d{1,3})\b)/i

const CN_NUM: Record<string, number> = {
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4,
  五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
}

/** 中文数字（第一季 / 第十二季 / 第二十三季） */
function cnNumber(s: string): number | null {
  if (/^\d+$/.test(s)) return Number(s)
  let total = 0
  let current = 0
  for (const ch of s) {
    if (ch === '百') {
      total += (current || 1) * 100
      current = 0
    } else if (ch === '十') {
      total += (current || 1) * 10
      current = 0
    } else if (ch in CN_NUM) {
      current = CN_NUM[ch]
    } else {
      return null
    }
  }
  return total + current
}

/** 从标题里解析季号（解析不出返回 null） */
export function seasonFromTitle(title: string): number | null {
  const m = title.match(SEASON_RE)
  if (!m) return null
  const n = cnNumber(m[1] ?? m[2])
  return n !== null && n >= 1 && n <= 200 ? n : null
}

const SEASON_RE_G = new RegExp(SEASON_RE.source, 'gi')

/** 保留标题里季号的书写风格：第（01）季 → 第（02）季、第 2 季 → 第 3 季、Season 2 → Season 3 */
const SEASON_STYLE_RE = /(第\s*[（(]?\s*)(\d{1,3})(\s*[）)]?\s*季)|\b(season\s*)(\d{1,3})\b/i

export function seasonTitleFollowingStyle(
  baseTitle: string,
  seasonNumber: number,
  sourceTitle = '',
  sourceSeason: number | null = null
): string {
  const src = sourceTitle.trim()
  const m = src.match(SEASON_STYLE_RE)
  if (!m) {
    // 原标题不带季号、季号单独记在 season 字段：新季也只用纯标题，靠季号字段区分
    if (sourceSeason && sourceSeason > 0) return baseTitle
    return `${baseTitle} 第${seasonNumber}季`
  }
  const formatNumber = (digits: string) => {
    const width = digits.length > 1 && digits.startsWith('0') ? digits.length : 0
    return width ? String(seasonNumber).padStart(width, '0') : String(seasonNumber)
  }
  if (m[4] !== undefined) {
    return src.replace(SEASON_STYLE_RE, (full: string, _pre, _digits, _post, _prefix, digits: string) => {
      return full.slice(0, full.length - digits.length) + formatNumber(digits)
    })
  }
  return src.replace(SEASON_STYLE_RE, (_full: string, pre: string, digits: string, post: string) => {
    return pre + formatNumber(digits) + post
  })
}

/** 去掉标题里的季号，用于 TMDB 搜索（TMDB 的剧集条目不分季，带季号会搜空） */
export function stripSeasonMarker(title: string): string {
  const cleaned = title
    .replace(SEASON_RE_G, ' ')
    .replace(/[（(【\[]\s*[）)】\]]/g, ' ') // 清掉只包着季号的空括号
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned || title.trim()
}
