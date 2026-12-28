export interface AppSettings {
  customVideoDir: string;
  customFfmpegPath: string;
  defaultExportDir: string;
  namingTemplate: string;
  defaultTrimIntro: boolean;
  defaultIntroSec: number;
  defaultTrimOutro: boolean;
  defaultOutroMode: 'keep_logo' | 'full' | string;
  defaultOutroKeepLogoSec: number;
  defaultOutroFullSec: number;
  gitHubMirrorUrl?: string;
  dismissFfmpegPrompt?: boolean;
  ignoredUpdateVersion?: string;
}

export interface VideoMetadata {
  alias: string;
  hero: string;
  map: string;
  tags: string[];
  favorite: boolean;
  notes: string;
}

export interface VideoItem {
  id: string;
  fileName: string;
  fullPath: string;
  sizeBytes: number;
  lastModified: string;
  detectedHero: string;
  detectedMap: string;
  detectedDate: string;
  detectedHighlightType: string;
  capturedAt: string;
  seasonId: string;
  seasonLabel: string;
  rawHeroId?: number | null;
  rawMapId?: number | null;
  metadataSource: string;
  durationSec: number;
  metadata: VideoMetadata;
  hasThumb: boolean;
  mediaVersion: string;
}

export interface OverwatchStatus {
  documentsPath: string;
  settingsIniPath: string;
  settingsIniExists: boolean;
  defaultVideoPath: string;
  iniVideoPath: string;
  activeVideoPath: string;
  videoPathExists: boolean;
  videoCount: number;
  totalSizeBytes: number;
  isGameRunning: boolean;
  ffmpegAvailable: boolean;
  ffmpegPath: string;
  ffmpegSource: 'bundled' | 'managed' | 'custom' | 'path' | 'none' | string;
}

export interface SeasonOption {
  id: string;
  label: string;
  startDate: string;
  endDate: string;
}

export interface StatusResponse {
  appVersion: string;
  appEdition: 'Lite' | 'Full' | string;
  videos?: VideoItem[];
  filteredOutCount?: number;
  status: OverwatchStatus;
  settings: AppSettings;
  heroes: string[];
  maps: string[];
  presetTags: string[];
  seasons: SeasonOption[];
}

export interface FfmpegDownloadStatus {
  state: 'idle' | 'downloading' | 'extracting' | 'verifying' | 'completed' | 'failed' | 'cancelled' | string;
  progressPercent: number;
  downloadedBytes: number;
  totalBytes: number;
  speedBytesPerSec: number;
  sourceLabel: string;
  message: string;
  installedPath: string;
  error: string;
  available: boolean;
  path: string;
  source: string;
}

export interface UpdateStateResponse {
  status: 'idle' | 'checking' | 'available' | 'up_to_date' | 'downloading' | 'verifying' | 'ready' | 'error' | string;
  currentVersion: string;
  edition: string;
  latestVersion: string;
  tagName: string;
  releaseNotes: string;
  assetName: string;
  assetSize: number;
  progressPercent: number;
  downloadedBytes: number;
  totalBytes: number;
  speedBytesPerSec: number;
  sourceLabel?: string;
  message: string;
  error: string;
  ignoredVersion: string;
  isIgnored: boolean;
}

export interface UpdateCheckResult {
  ok: boolean;
  hasUpdate: boolean;
  currentVersion: string;
  edition: string;
  latestVersion: string;
  tagName: string;
  releaseNotes?: string;
  assetName?: string;
  assetSize?: number;
  message: string;
}

export interface ExportRequest {
  videoId: string;
  mode: 'copy' | 'wechat' | 'bilibili' | 'gif' | 'target_size' | 'custom' | string;
  outputToClipboard: boolean;
  deferClipboard?: boolean;
  outputDir: string;
  outputName: string;
  overwrite?: boolean;
  customResolution: string;
  customFps: string;
  customCrf: number;
  targetSizeMb?: number | null;
  vertical9x16: boolean;
  verticalStyle: 'blur_bg' | 'center_crop' | string;
  blurTopAuthor: boolean;
  blurBottomBattleTag: boolean;
  gifQuality: 'fast' | 'balanced' | 'hd' | string;
  trimStartSec?: number | null;
  trimEndSec?: number | null;
  trimOutroSec?: number | null;
  audioMode: 'keep' | 'mute' | 'normalize' | string;
  speed: number;
}

export interface ConcatExportRequest {
  videoIds: string[];
  outputName: string;
  outputToClipboard: boolean;
  outputDir: string;
  customResolution: string;
  customFps: string;
  customCrf: number;
  targetSizeMb?: number | null;
  trimIntro: boolean;
  introSec: number;
  trimOutro: boolean;
  outroSec: number;
  audioMode: 'keep' | 'mute' | 'normalize' | string;
}

export interface ExportJobStatus {
  jobId: string;
  state: 'running' | 'completed' | 'failed' | 'cancelled' | string;
  progressPercent: number;
  message: string;
  outputPath: string;
  sourceSizeBytes: number;
  outputSizeBytes: number;
  copiedToClipboard: boolean;
  isTempClipboardFile: boolean;
}

export interface AutoCutResult {
  durationSec: number;
  introEndSec: number;
  outroStartSec: number;
  outroLogoEndSec: number;
  outroKeepLogoTrimSec: number;
  outroFullTrimSec: number;
  detectedIntro: boolean;
  detectedOutro: boolean;
  message: string;
}

export interface VideoProbeInfo {
  available: boolean;
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  bitrateKbps: number;
  videoCodec: string;
  audioCodec: string;
  hasAudio: boolean;
  fileSizeBytes: number;
  message: string;
}

export interface DuplicateVideoItemDto {
  id: string;
  fileName: string;
  sizeBytes: number;
  lastModified: string;
  hero: string;
  map: string;
  alias: string;
  favorite: boolean;
}

export interface DuplicateVideoGroupDto {
  sha256: string;
  sizeBytes: number;
  wastedBytes: number;
  videos: DuplicateVideoItemDto[];
}

export interface DuplicateScanResponse {
  totalScanned: number;
  duplicateGroupCount: number;
  extraFileCount: number;
  totalWastedBytes: number;
  groups: DuplicateVideoGroupDto[];
}

export interface BatchRenameItemDto {
  id: string;
  newName: string;
}

export interface BatchRenameRequest {
  items: BatchRenameItemDto[];
  preserveTimestamps: boolean;
  allowSuffixOnConflict: boolean;
}

export interface BatchRenameResultItemDto {
  oldId: string;
  newId: string;
  status: 'renamed' | 'skipped' | 'failed' | string;
  error?: string;
}

export interface BatchRenameResponse {
  ok: boolean;
  renamed: number;
  skipped: number;
  failed: number;
  results: BatchRenameResultItemDto[];
}

export interface SyncTimestampsRequest {
  ids: string[];
}

export interface SyncTimestampsResponse {
  ok: boolean;
  updated: number;
  skipped: number;
  failed: number;
}

export interface MovieExportConfig {
  iniPath: string;
  iniExists: boolean;
  isGameRunning: boolean;
  videoPath: string;
  height: string;
  fps: string;
  quality: string;
  superSample: string;
  type: string;
  useHardware: string;
}

export interface HeroControlEntry {
  hero: string;
  sensitivity?: number | null;
  scopedSensitivity?: number | null;
  crosshairNote: string;
  keybindNote: string;
}

export interface AccountControlMemo {
  id: string;
  accountName: string;
  battleTag: string;
  mouseDpi: number;
  globalSensitivity: number;
  scopedSensitivity?: number | null;
  crosshairType: string;
  crosshairColor: string;
  crosshairThickness: string;
  crosshairLength: string;
  crosshairGap: string;
  crosshairOpacity: string;
  crosshairDotSize: string;
  generalNotes: string;
  heroOverrides: HeroControlEntry[];
  updatedAt?: string;
}

// === NetEase Dashen Stats DTOs ===

export interface DashenAuthStatusResponse {
  authorized: boolean;
  roleId: string;
  server: number;
  dts: number;
  savedBattleTag: string;
  hasSelfCustomerToken: boolean;
  blocked403: boolean;
  cooldownRemainingSec: number;
}

export interface DashenRoleRankDto {
  roleKey: 'tank' | 'damage' | 'support' | 'open' | string;
  roleName: string;
  currentRank: string;
  peakRank: string;
  isRanked: boolean;
  rankSeason: string;
  coreLabel: string;
  games: number;
  wins: number;
  losses: number;
  winRate: number;
  kda: number;
  maxWinStreak: number;
  coreCount: number;
  aveKill: number;
  aveDeath: number;
  aveHeroDamage: number;
  aveFinalHit: number;
  frequentHeroNames: string[];
}

export interface DashenSeasonSummaryDto {
  queueSource: string;
  matchSum: number;
  winSum: number;
  lossSum: number;
  winRate: number;
  aveKill: number;
  aveAssist: number;
  aveDeath: number;
  aveHeroDamage: number;
  aveCure: number;
  aveResistDamage: number;
  aveFinalHit: number;
  aveIndividualKill?: number;
  serverKill: number;
  serverDeath: number;
  serverDamage: number;
  serverCure: number;
  serverResistDamage: number;
  maxKill: number;
  maxDamage: number;
  maxCure: number;
  maxResistDamage: number;
}

export interface DashenRecentFormDto {
  roleName: string;
  winRate: number;
  aveKill: number;
  aveAssist: number;
  aveDamage: number;
  aveCure: number;
  aveResistDamage: number;
}

export interface DashenFrequentHeroDto {
  heroGuid: string;
  heroName: string;
  roleName: string;
}

export interface DashenHeroStatDto {
  queueType: 'preset' | 'open' | 'all' | string;
  heroName: string;
  roleName: string;
  iconUrl: string;
  heroLevel: number;
  heroRankText: string;
  heroRankScore?: number;
  games: number;
  wins: number;
  winRate: number;
  playTimeSec: number;
  kills: number;
  assists: number;
  deaths: number;
  finalHits: number;
  heroDamage: number;
  healing: number;
  resistDamage: number;
  aveKills: number;
  aveAssists: number;
  aveDeaths: number;
  aveFinalHits: number;
  aveHeroDamage: number;
  aveHealing: number;
  aveResistDamage: number;
  per10Kills: number;
  per10Assists: number;
  per10Deaths: number;
  per10FinalHits: number;
  per10HeroDamage: number;
  per10Healing: number;
  per10ResistDamage: number;
  weaponAccuracy: number;
  critAccuracy: number;
}

export interface DashenMatchSummaryDto {
  matchId: string;
  result: 'win' | 'loss' | 'draw' | 'unknown' | string;
  resultText: string;
  gameMode: string;
  gameModeZh: string;
  instanceTypeZh: string;
  mapName: string;
  mapModeZh: string;
  heroName: string;
  heroIcon: string;
  roleName: string;
  rankText: string;
  teamScore: number;
  opponentScore: number;
  kills: number;
  deaths: number;
  assists: number;
  finalHits: number;
  heroDamage: number;
  healing: number;
  resistDamage: number;
  damageTaken: number;
  healingTaken: number;
  beginTs: number;
  durationSec: number;
  killMax: boolean;
  heroDamageMax: boolean;
  cureMax: boolean;
  resistDamageMax: boolean;
}

export interface DashenPlayerOverview {
  battleTag: string;
  bnetId: string;
  customerToken: string;
  iconUrl: string;
  title: string;
  titleIconUrl: string;
  level: string;
  endorsementLevel: string;
  gameTimeText: string;
  honorReceived: number;
  honorSent: number;
  reportedCount: number;
  honorComment: string;
  honorUpdatedDate?: string;
  season: string;
  rankFallbackSeason: string;
  gameMode: string;
  hasMore: boolean;
  fromCache: boolean;
  notice: string;
  summary?: DashenSeasonSummaryDto | null;
  queueSummaries: Record<string, DashenSeasonSummaryDto>;
  recentForm?: DashenRecentFormDto | null;
  frequentHeroes: DashenFrequentHeroDto[];
  roleRanks: DashenRoleRankDto[];
  heroStats: DashenHeroStatDto[];
  matches: DashenMatchSummaryDto[];
}

export interface DashenPerkDto {
  guid: string;
  level: number;
  name: string;
}

export interface DashenHeroSwapDto {
  heroName: string;
  useTimeSec: number;
  useTimeRate: number;
  kills: number;
  assists: number;
  deaths: number;
  finalHits: number;
  heroDamage: number;
  healing: number;
  resistDamage: number;
  weaponAccuracy: number;
  critAccuracy: number;
}

export interface DashenMatchPlayerDto {
  battleTag: string;
  bnetId: string;
  customerToken: string;
  team: 'ally' | 'enemy' | string;
  heroName: string;
  heroIcon: string;
  roleName: string;
  rankText: string;
  rankSeason: string;
  rankRoleName?: string;
  isRanked: boolean;
  kills: number;
  deaths: number;
  assists: number;
  finalHits: number;
  heroDamage: number;
  healing: number;
  resistDamage: number;
  damageTaken: number;
  healingTaken: number;
  objectiveTimeSec: number;
  isSelf: boolean;
  killMax: boolean;
  heroDamageMax: boolean;
  cureMax: boolean;
  resistDamageMax: boolean;
  perks: DashenPerkDto[];
  friendBnetIds: string[];
  partyGroup: number;
  endorsedCount: number;
  encounterCount: number;
  encounterSummaryText: string;
}

export interface DashenMatchDetailResponse {
  matchId: string;
  mapName: string;
  gameMode: string;
  gameModeZh: string;
  resultText: string;
  teamScore: number;
  opponentScore: number;
  rankRangeText: string;
  beginTs: number;
  durationSec: number;
  fromCache: boolean;
  teamBanHeroes: string[];
  enemyBanHeroes: string[];
  selfHeroSwaps: DashenHeroSwapDto[];
  allies: DashenMatchPlayerDto[];
  enemies: DashenMatchPlayerDto[];
}

export interface DashenFriendDto {
  battleTag: string;
  bnetId: string;
  customerToken: string;
  iconUrl: string;
  title: string;
  rankText: string;
  isRanked: boolean;
  matchCount: number;
  winCount: number;
  winRate: number;
  playTimeSec: number;
  maxWinningStreak: number;
}

export interface DashenFriendAwardDto {
  awardKey: string;
  awardTitle: string;
  battleTag: string;
  bnetId: string;
  customerToken: string;
  iconUrl: string;
  valueText: string;
}

export interface DashenFriendsResponse {
  season: number;
  mode: string;
  sortKey: string;
  fromCache: boolean;
  friends: DashenFriendDto[];
  awards: DashenFriendAwardDto[];
}

export interface DashenShareDailyDto {
  date: string;
  wins: number;
  losses: number;
  draws: number;
  total: number;
  winRate: number;
}

export interface DashenShareHeroTopDto {
  heroName: string;
  heroIcon: string;
  roleName: string;
  games: number;
  wins: number;
  playTimeSec: number;
  winRate: number;
  aveKills: number;
  aveDeaths: number;
  aveDamage: number;
  aveHealing: number;
}

export interface DashenSharePartnerDto {
  battleTag: string;
  bnetId: string;
  customerToken: string;
  iconUrl: string;
  games: number;
  wins: number;
  losses: number;
  winRate: number;
}

export interface DashenShareTeamSizeDto {
  sizeLabel: string;
  size: number;
  games: number;
  wins: number;
  winRate: number;
}

export interface DashenShareRatingDistDto {
  label: string;
  count: number;
  rate: number;
}

export interface DashenShareReportResponse {
  gameMode: string;
  roleType: string;
  timeType: string;
  dateRange: string;
  battleTag: string;
  iconUrl: string;
  totalGames: number;
  gameTimeSec: number;
  wins: number;
  losses: number;
  winRate: number;
  aveKills: number;
  aveDeaths: number;
  aveAssists: number;
  aveDamage: number;
  aveHealing: number;
  aveResistDamage: number;
  fromCache: boolean;
  notice: string;
  daily: DashenShareDailyDto[];
  heroTop3: DashenShareHeroTopDto[];
  bestPartners: DashenSharePartnerDto[];
  worstPartners: DashenSharePartnerDto[];
  teamSizes: DashenShareTeamSizeDto[];
  ratingDist?: DashenShareRatingDistDto[];
}

export interface DashenEncounterSummaryDto {
  bnetId: string;
  battleTag: string;
  customerToken: string;
  totalMatches: number;
  allyGames: number;
  allyWins: number;
  allyLosses: number;
  enemyGames: number;
  enemyWins: number;
  enemyLosses: number;
  lastSeenTs: number;
  lastMapName: string;
}

export interface DashenBookmarkDto {
  id: string;
  battleTag: string;
  customerToken: string;
  bnetId: string;
  note: string;
  addedAt: string;
}

export interface DashenMatchNoteDto {
  matchId: string;
  note: string;
  tags: string[];
  updatedAt: string;
}

export interface DashenLocalGroupStatDto {
  key: string;
  label: string;
  subLabel: string;
  games: number;
  wins: number;
  losses: number;
  draws: number;
  winRate: number;
  avgKills: number;
  avgDeaths: number;
  avgDamage: number;
  avgHealing: number;
}

export interface DashenBanStatDto {
  heroName: string;
  roleName: string;
  totalBans: number;
  teamBans: number;
  enemyBans: number;
  banRate: number;
}

export interface DashenLocalTrendPointDto {
  matchId: string;
  beginTs: number;
  mapName: string;
  heroName: string;
  result: string;
  kills: number;
  deaths: number;
  assists: number;
  netDelta: number;
}

export interface DashenLocalRecordDto {
  key: string;
  title: string;
  valueText: string;
  numericValue: number;
  heroName: string;
  mapName: string;
  result: string;
  matchId: string;
  beginTs: number;
}

export interface DashenLocalAnalyticsResponse {
  totalCachedMatches: number;
  selfMatches: number;
  wins: number;
  losses: number;
  draws: number;
  winRate: number;
  banEnabledMatches: number;
  maps: DashenLocalGroupStatDto[];
  heroes: DashenLocalGroupStatDto[];
  partySizes: DashenLocalGroupStatDto[];
  timeBuckets: DashenLocalGroupStatDto[];
  topBannedHeroes: DashenBanStatDto[];
  recentTrend: DashenLocalTrendPointDto[];
  records: DashenLocalRecordDto[];
  notice: string;
}

export interface DashenSeasonRoleRankDto {
  roleKey: 'tank' | 'damage' | 'support' | 'open' | string;
  roleName: string;
  currentRank: string;
  peakRank: string;
  isRanked: boolean;
  games: number;
  wins: number;
  losses: number;
  winRate: number;
  kda: number;
}

export interface DashenSeasonRankItemDto {
  season: string;
  hasData: boolean;
  fromCache: boolean;
  totalGames: number;
  totalWins: number;
  winRate: number;
  roles: DashenSeasonRoleRankDto[];
}

export interface DashenCareerPeakRankDto {
  roleKey: string;
  roleName: string;
  peakRank: string;
  peakSeason: string;
}

export interface DashenSeasonRanksResponse {
  battleTag: string;
  customerToken: string;
  bnetId: string;
  cacheHits: number;
  fetchedCount: number;
  remainingCount: number;
  abortedByRateLimit: boolean;
  notice: string;
  careerPeaks: DashenCareerPeakRankDto[];
  seasons: DashenSeasonRankItemDto[];
}
