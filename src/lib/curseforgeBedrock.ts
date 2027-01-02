/**
 * CurseForge 基岩版（Bedrock）社区内容接口。
 *
 * 基岩版在 CurseForge 上是**独立游戏**（gameId 78022），分类用 classId 区分：
 *   世界（地图） 6913 · 资源包（材质） 6929 · 行为包 / 附加内容 4984 · 皮肤 6925
 * 文件类型是 .mcworld / .mcpack / .mcaddon，下载后由内核 `bedrock_content_import`
 * 直接解到实例对应的内容目录，不经过 Java 那套 classId / 加载器逻辑。
 *
 * Modrinth 没有基岩版内容（loader 与 game_version 全是 Java 版），所以这里只走
 * CurseForge；请求同样经内核 `curseforge_fetch` 转发（有 Key 直连，没 Key 走 MCIM 镜像）。
 * 文档：https://docs.curseforge.com/rest-api/
 */
import { call } from './bridge'

/** CurseForge 的「Minecraft Bedrock Edition」游戏 ID。 */
export const BEDROCK_GAME_ID = 78022

/** 基岩版内容分类。 */
export type BedrockCat = 'world' | 'resourcepack' | 'behavior' | 'skin'

export interface BedrockCatMeta {
  key: BedrockCat
  /** 页面上的中文名 */
  label: string
  /** CurseForge classId */
  classId: number
  /** 这类包常见的扩展名（安装时按它挑文件） */
  extensions: string[]
  /** 列出没数据时的说明 */
  empty: string
}

export const BEDROCK_CATS: BedrockCatMeta[] = [
  {
    key: 'world',
    label: '世界',
    classId: 6913,
    extensions: ['.mcworld', '.mctemplate', '.mcpack'],
    empty: '没有找到世界。换个关键词，或去 CurseForge 的 Minecraft Bedrock 地图分类看看。',
  },
  {
    key: 'resourcepack',
    label: '资源包',
    classId: 6929,
    extensions: ['.mcpack', '.mcaddon', '.zip'],
    empty: '没有找到资源包。',
  },
  {
    key: 'behavior',
    label: '行为包',
    classId: 4984,
    extensions: ['.mcaddon', '.mcpack', '.zip'],
    empty: '没有找到行为包 / 附加内容。',
  },
  {
    key: 'skin',
    label: '皮肤包',
    classId: 6925,
    extensions: ['.mcpack', '.mcaddon', '.zip'],
    empty: '没有找到皮肤包。',
  },
]

export interface BedrockProject {
  /** CurseForge 数字 id */
  id: number
  slug: string
  title: string
  summary: string
  downloads: number
  iconUrl: string
  dateModified: string
  author: string
  categories: string[]
}

export interface BedrockFile {
  id: number
  name: string
  fileName: string
  downloadUrl: string
  size: number
  gameVersions: string[]
}

interface CfMod {
  id: number
  name?: string
  slug?: string
  summary?: string
  downloadCount?: number
  dateModified?: string
  logo?: { thumbnailUrl?: string; url?: string }
  authors?: Array<{ name?: string }>
  categories?: Array<{ name?: string }>
}

interface CfFile {
  id: number
  displayName?: string
  fileName?: string
  fileLength?: number
  gameVersions?: string[]
  downloadUrl?: string | null
}

/** 搜索路径（分页从 0 开始，按下载量倒序，与 Java 那边同一套排序）。 */
export function buildBedrockSearchPath(params: {
  cat: BedrockCat
  name: string
  page: number
  pageSize: number
  gameVersion?: string
}): string {
  const meta = BEDROCK_CATS.find((c) => c.key === params.cat) ?? BEDROCK_CATS[0]
  const query = new URLSearchParams({
    gameId: String(BEDROCK_GAME_ID),
    classId: String(meta.classId),
    index: String(params.page * params.pageSize),
    pageSize: String(params.pageSize),
    sortField: '2',
    sortOrder: 'desc',
  })
  if (params.name.trim()) query.set('searchFilter', params.name.trim())
  if (params.gameVersion?.trim()) query.set('gameVersion', params.gameVersion.trim())
  return `/mods/search?${query.toString()}`
}

/** 搜索一类基岩版内容。 */
export async function searchBedrockContent(params: {
  cat: BedrockCat
  name: string
  page: number
  pageSize: number
  gameVersion?: string
}): Promise<{ total: number; projects: BedrockProject[] }> {
  const raw = await call<string>('curseforge_fetch', { path: buildBedrockSearchPath(params) })
  const body = JSON.parse(raw) as { data?: CfMod[]; pagination?: { totalCount?: number } }
  const items = body.data ?? []
  return {
    total: body.pagination?.totalCount ?? items.length,
    projects: items.map((m) => ({
      id: m.id,
      slug: m.slug ?? String(m.id),
      title: m.name ?? `CurseForge #${m.id}`,
      summary: m.summary ?? '',
      downloads: m.downloadCount ?? 0,
      iconUrl: m.logo?.thumbnailUrl ?? m.logo?.url ?? '',
      dateModified: m.dateModified ?? '',
      author: m.authors?.[0]?.name ?? '',
      categories: (m.categories ?? []).map((c) => c.name ?? '').filter(Boolean),
    })),
  }
}

/** 项目页外链（行尾「在浏览器打开」）。 */
export function bedrockProjectUrl(cat: BedrockCat, slug: string): string {
  const section: Record<BedrockCat, string> = {
    world: 'worlds',
    resourcepack: 'texture-packs',
    behavior: 'addons',
    skin: 'skins',
  }
  return `https://www.curseforge.com/minecraft-bedrock/${section[cat]}/${encodeURIComponent(slug)}`
}

/** 一个项目的最新文件列表（体积小的排前面，便于直接安装）。 */
export async function loadBedrockFiles(projectId: number): Promise<BedrockFile[]> {
  const raw = await call<string>('curseforge_fetch', {
    path: `/mods/${projectId}/files?pageSize=50&index=0`,
  })
  const files = (JSON.parse(raw) as { data?: CfFile[] }).data ?? []
  return files.map((f) => ({
    id: f.id,
    name: f.displayName ?? f.fileName ?? `#${f.id}`,
    fileName: f.fileName ?? '',
    downloadUrl: f.downloadUrl ?? '',
    size: f.fileLength ?? 0,
    gameVersions: f.gameVersions ?? [],
  }))
}

/** 挑一个能直接装的包：优先扩展名匹配，且必须有直链。 */
export function pickInstallable(files: BedrockFile[], cat: BedrockCat): BedrockFile | null {
  const meta = BEDROCK_CATS.find((c) => c.key === cat) ?? BEDROCK_CATS[0]
  const usable = files.filter((f) => f.downloadUrl && f.fileName)
  const matched = usable.filter((f) =>
    meta.extensions.some((ext) => f.fileName.toLowerCase().endsWith(ext)),
  )
  const pool = matched.length ? matched : usable
  return pool.sort((a, b) => a.size - b.size)[0] ?? null
}
