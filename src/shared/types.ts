/** Global screen coordinates in device-independent pixels. */
export interface CursorPoint { x: number; y: number }
export interface ScreenBounds extends CursorPoint { width: number; height: number }
export interface CursorGeometry { origin: CursorPoint; display: ScreenBounds }
export type KiteMood = 'idle' | 'listening' | 'thinking' | 'talking';
export type ProviderId = 'openai' | 'anthropic' | 'google' | 'groq' | 'moonshot' | 'deepseek';
export type SecretId = ProviderId | 'cartesia';
export interface ModelSelection { provider: ProviderId; id: string }
export interface ModelEntry extends ModelSelection { label: string; supportsVision: boolean; supportsTools: boolean; tier: 'flagship' | 'fast' | 'budget' }
export interface VoiceChoice { id: string; name: string }
export interface AppSettings { onboardingComplete: boolean; hotkey: import('./release').Modifier[]; launchOnStartup: boolean; reducedMotion: boolean; toolApprovals: Partial<Record<import('./release').ConfigurableTool, boolean>>; visionModel: ModelSelection; screenWithoutAsking: boolean; keepScreenshots: boolean; model: ModelSelection; fallbackEnabled: boolean; fallback: ModelSelection; ttsEnabled: boolean; voiceId: string; speed: number; dryRun: boolean; searchEngine: 'google' | 'bing' | 'duckduckgo'; guideMode: boolean; whiteboard: boolean; /** Show whiteboard captions even while Kite speaks them. */ boardCaptions: boolean; computerUse: boolean; kiteSize: import('./release').KiteSize; earcons: boolean; liveliness: import('./release').Liveliness; kiteSkin: import('./release').KiteSkin;
  /** Where the desktop companion rests. Missing older preferences use the screen edge. */
  kitePlacement?: import('./release').KitePlacement;
  /** What tasks and jobs may do without asking (ADR 014). */
  permissions: import('./permissions').PermissionSettings;
  /** The model that runs tasks and jobs; null picks one automatically (agent.ts `jobsModel`). */
  jobsModel: ModelSelection | null;
  /** Specialist diagram planner; null uses the measured automatic preference. */
  boardModel?: ModelSelection | null;
  /** Memory's master switch: off, nothing is saved or used (saved facts stay until deleted). */
  memory: boolean }
export interface AboutInfo { version: string; updateStatus: string; updateReady: boolean }
export interface SettingsSnapshot { settings: AppSettings; models: ModelEntry[]; voices: VoiceChoice[]; keys: Record<SecretId, boolean>; boardPlannerEnabled?: boolean }
export type KeyStatus = 'ok' | 'invalid key' | 'no credit / rate-limited' | 'network error' | 'model unavailable';
export interface Timing { captureMs?: number; transcribeMs: number; firstTokenMs: number; totalMs: number; ttsFirstAudioMs?: number; voiceToVoiceMs?: number; voiceAverageMs?: number }
export type VoiceEventType = 'ptt:start' | 'ptt:stop' | 'ptt:cancel' | 'ptt:tooShort' | 'text:start' | 'conversation:started'
  | 'voice:thinking' | 'voice:transcript' | 'voice:empty' | 'voice:aborted' | 'voice:level'
  | 'vision:attached' | 'vision:routed' | 'vision:done' | 'llm:delta' | 'llm:done' | 'llm:error' | 'model:changed' | 'model:fallback' | 'voice:muted' | 'voice:metrics'
  | 'tool:approvalRequired' | 'tool:decision' | 'tool:executing' | 'tool:result' | 'approval:resume' | 'approval:reply' | 'reminder:fired'
  | 'tts:start' | 'tts:chunk' | 'tts:timestamps' | 'tts:done' | 'tts:stop' | 'tts:error' | 'tts:position' | 'guide:announce';
/** Where native playback of a spoken answer is: seconds heard, seconds handed to the device, and loudness 0..1. */
export interface SpeechPosition { state: 'started' | 'playing' | 'ended' | 'failed'; elapsed: number; played: number; level: number }
export interface VoiceEvent { type: VoiceEventType; id: number; text?: string; title?: string; setup?: boolean; timing?: Timing; settings?: boolean;
  /** The push-to-talk sound cue already played from the native helper; the renderer must not play it again. */
  nativeEarcon?: boolean;
  /** This press records in the native helper; the renderer only sends its strokes and marks on release. */
  nativeMic?: boolean;
  /** Microphone level 0..1 from the native helper while recording (voice:level). */
  level?: number;
  /** This answer's audio plays in the native helper (stream number); its chunks arrive without audio. */
  speechStream?: number;
  position?: SpeechPosition;
  conversationId?: string;
  modelLabel?: string; replyLabel?: string;
  attachment?: import('./vision').ScreenAttachment;
  approval?: ApprovalCard; decision?: ToolDecision; toolName?: string; success?: boolean; reminderId?: number;
  question?: string;
  audio?: ArrayBuffer; timestamps?: { words: string[]; start: number[]; end: number[] }; }
export type ToolDecision = 'approved' | 'denied' | 'timeout' | 'auto';
export interface ApprovalCard { approvalId: string; toolName: string; summary: string; input: unknown; /** 0 means no countdown while this app session stays open. */ expiresAt: number; dryRun: boolean; state?: 'waiting' | 'postponed' | 'reviewing'; reviewError?: string }
export interface ToolAudit { id: number; message_id: number | null; tool: string; input_json: string; summary: string; decision: ToolDecision; result_json: string | null; error: string | null; dry_run: number; duration_ms: number; created_at: number }
export interface Reminder { id: number; at: number; label: string; status: 'pending' | 'fired' | 'cancelled' }
export interface OperationResult { ok: boolean; error?: string }
export type View = 'settings' | 'history' | 'memory' | 'onboarding' | 'agents' | 'helpers' | 'schedules';
export interface KiteAPI {
  saveAgentSchedule(input: import('./schedules').ScheduleDraft): Promise<import('./background').BackgroundResult>;
  controlAgentSchedule(input: import('./schedules').ScheduleControl): Promise<import('./background').BackgroundResult>;
  agentScheduleHistory(input: { id: string; before?: number }): Promise<import('./schedules').ScheduleHistory | null>;
  backgroundSnapshot(): Promise<import('./background').BackgroundSnapshot | null>;
  mailState(): Promise<import('./mail').MailConnectionState | null>;
  prepareCareerJob(input: { runId: string; revision: number; jobKey: string }): Promise<import('./background').BackgroundResult>;
  scoutMailBriefing(input: { runId: string; revision: number }): Promise<import('./background').BackgroundResult>;
  applicationBrowser(input: { runId: string; revision: number; action: 'open' | 'check' }): Promise<import('./background').BackgroundResult>;
  configureMail(): Promise<import('./background').BackgroundResult>;
  connectMail(input?: { id: string; revision: number }): Promise<import('./background').BackgroundResult>;
  cancelMailConnect(): Promise<import('./background').BackgroundResult>;
  disconnectMail(input: { id: string; revision: number }): Promise<import('./background').BackgroundResult>;
  openMailSource(input: { runId: string; messageId: string }): Promise<import('./background').BackgroundResult>;
  backgroundHealth(): Promise<import('./background').BackgroundHealth | null>;
  backgroundDetail(id: string, after?: number): Promise<import('./background').BackgroundDetail | null>;
  saveBackgroundAgent(input: import('./background').AgentDraft): Promise<import('./background').BackgroundResult>;
  archiveBackgroundAgent(id: string, revision: number): Promise<import('./background').BackgroundResult>;
  startBackgroundRun(input: import('./background').StartRunInput): Promise<import('./background').BackgroundResult>;
  controlBackgroundRun(input: import('./background').RunControl): Promise<import('./background').BackgroundResult>;
  answerBackgroundRun(input: import('./background').RunAnswer): Promise<import('./background').BackgroundResult>;
  chooseBackgroundFiles(): Promise<import('./background').BackgroundResult & { files: import('./background').BackgroundFile[] }>;
  backgroundArtifact(input: { runId: string; artifactId: string; action: 'preview' | 'open' | 'reveal' | 'save' }): Promise<import('./background').BackgroundResult>;
  onBackgroundChanged(callback: () => void): () => void;
  setHotkeyRecording(active: boolean): void;
  onViewChange(callback: (view: View, runId?: string) => void): () => void;
  onAppEvent(callback: (event: import('./release').AppEvent) => void): () => void;
  openView(view: View, runId?: string): void;
  openWebLink(url: string): Promise<{ ok: boolean; error?: string }>;
  taskDraft(key: string): Promise<string | null>;
  saveTaskDraft(key: string, value: string | null): Promise<void>;
  listMemory(): Promise<import('./memory').MemoryFact[]>;
  editMemory(id: number, patch: { label?: string; value?: string }): Promise<OperationResult>;
  /** null: forget everything (asks first). */
  deleteMemory(id: number | null): Promise<OperationResult>;
  exportMemory(): Promise<OperationResult>;
  undoMemory(token: string): Promise<OperationResult>;
  onMemoryChanged(callback: () => void): () => void;
  /** "Let's fly": close onboarding and hand its kite (client px in this window) to the overlay. */
  letsFly(from: import('./release').StageKite): void;
  listHistory(query?: string): Promise<import('./release').ConversationSummary[]>;
  listBoards(query?: string): Promise<import('./board').BoardSummary[]>;
  reopenBoard(id: string): Promise<OperationResult>;
  boardThumbnail(id: string, png: Uint8Array): void;
  historyDetail(id: string): Promise<import('./release').HistoryDetail>;
  /** The marked screenshot kept with a question, as a data URL, or null (UX-74). */
  historyScreenshot(messageId: number): Promise<string | null>;
  deleteHistory(id: string | null): Promise<OperationResult>;
  exportHistory(id: string): Promise<OperationResult>;
  reportFrame(fps: number, frameMs: number): void;
  getPerf(): Promise<import('./release').PerfSnapshot>;
  logEvent(event: 'renderer:ready' | 'renderer:error' | 'ui:first-frame', data?: { durationMs?: number }): void;
  focusOverlay(): void;
  getAbout(): Promise<AboutInfo | null>;
  aboutAction(action: 'logs' | 'report' | 'restart'): void;
  openKeyPage(provider: SecretId): void;
  releaseOverlay(): void;

  onScreenEvent(callback: (event: import('./vision').ScreenEvent) => void): () => void;
  screenPrepared(token: string, images: import('./vision').VisionImages | null): void;
  screenHidden(token: string): void;
  markScreen(id: number): void;
  testCapture(): Promise<OperationResult & { path?: string }>;
  onCursorUpdate(callback: (point: CursorPoint, geometry: CursorGeometry) => void): () => void;
  onDevPanelToggle(callback: () => void): () => void;
  setDevPanelBounds(bounds: ScreenBounds | null): void;
  setOverlayInteractive(isInteractive: boolean): void;
  openSettings(): void;
  hasKey(provider: SecretId): Promise<boolean>;
  setKey(provider: SecretId, key: string): Promise<OperationResult>;
  deleteKey(provider: SecretId): Promise<OperationResult>;
  approveTool(approvalId: string, approved: boolean, scope?: import('./agent').TaskScope): Promise<OperationResult>;
  manageApproval(approvalId: string, action: 'later' | 'review'): Promise<OperationResult>;
  getToolCalls(): Promise<ToolAudit[]>;
  onToolCallsChanged(callback: (calls: ToolAudit[]) => void): () => void;
  setDryRun(enabled: boolean): Promise<OperationResult>;
  rescanApps(): Promise<OperationResult>;
  dismissReminder(): void;
  getSettings(): Promise<SettingsSnapshot>;
  updateSettings(patch: Partial<AppSettings>): Promise<OperationResult>;
  onSettingsChanged(callback: (snapshot: SettingsSnapshot) => void): () => void;
  refreshModels(provider: ProviderId): Promise<OperationResult>;
  testKey(provider: SecretId): Promise<{ status: KeyStatus }>;
  refreshVoices(): Promise<OperationResult>;
  previewVoice(): Promise<OperationResult>;
  reportPlayback(id: number, event: 'started' | 'ended' | 'failed'): void;
  stopSpeech(id: number): void;
  /** Stops native playback of one stream (the renderer stopped its player). */
  stopNativeSpeech(stream: number): void;
  /** The OS Kite runs on, from Node's process.platform. */
  platform: string;
  submitText(text: string, approvalId?: string, target?: import('./replyTarget').ReplyTarget): Promise<OperationResult>;
  replyTargets(): Promise<import('./replyTarget').ReplyTargets | null>;
  selectReplyTarget(target: import('./replyTarget').ReplyTarget): Promise<OperationResult>;
  onReplyTargetsChanged(callback: (snapshot: import('./replyTarget').ReplyTargets) => void): () => void;
  selectChatModel(model: ModelSelection): Promise<OperationResult>;
  newConversation(): Promise<OperationResult>;
  continueConversation(id: string): Promise<OperationResult>;
  onConversationOpen(callback: (snapshot: import('./release').OpenConversation) => void): () => void;
  onVoiceEvent(callback: (event: VoiceEvent) => void): () => void;
  /** `marks`: ids of whiteboard elements the user drew over while speaking. */
  submitAudio(buffer: ArrayBuffer, interactionId: number, strokes?: import('./vision').Stroke[], marks?: string[]): Promise<OperationResult>;
  reportAudioResult(interactionId: number, result: 'empty' | 'micDenied' | 'captureFailed'): void;
  setBubbleBounds(bounds: ScreenBounds | null): void;
  onGuideEvent(callback: (view: import('./guide').GuideView | null) => void): () => void;
  guideControl(action: import('./guide').GuideAction): void;
  setGuideBounds(bounds: ScreenBounds | null): void;
  demoGuide(): Promise<OperationResult>;
  onBoardEvent(callback: (view: import('./board').BoardView | null) => void): () => void;
  boardControl(action: import('./board').BoardAction): void;
  boardCue(id: number, key: number, expectedMs: number, actualMs: number): void;
  boardDrawn(id: number, key: number): void;
  boardStarted(id: number, key: number): void;
  setBoardBounds(bounds: ScreenBounds | null): void;
  exportBoard(action: 'copy' | 'save', png: Uint8Array, title: string): Promise<OperationResult>;
    editBoard(id: number, action: import('./boardEditing').BoardEdit): Promise<OperationResult>;
    askBoard(id: number, ids: string[], question: string): Promise<OperationResult>;
    onBoardImageRequest(callback: (request: { request: string; id: number; revision: string }) => void): () => void;
    boardImage(request: string, id: number, revision: string, png: Uint8Array): void;
    exportBoardFile(format: import('./boardExports').BoardExportFormat, id: number, revision: string, content?: string | Uint8Array): Promise<OperationResult>;
    setBoardAppearance(id: number, appearance: import('./boardDelight').BoardAppearance): Promise<OperationResult>;
    prepareBoardVideo(id: number, revision: string): Promise<OperationResult & { plan?: import('./boardVideo').BoardVideoPlan }>;
    boardNarration(token: string, beat: number): Promise<OperationResult & { audio?: import('./boardVideo').BoardNarration }>;
    cancelBoardVideo(token: string): void;
    saveBoardVideo(token: string, bytes: Uint8Array): Promise<OperationResult>;
  demoBoard(): Promise<OperationResult>;
  onTaskEvent(callback: (view: import('./agent').TaskView | null) => void): () => void;
  taskControl(action: import('./agent').TaskAction): void;
  /** Pick an option of the task's open choice; -1 for none of them. */
  taskChoose(index: number, remember?: boolean): void;
  setTaskBounds(bounds: ScreenBounds | null): void;
  printRecentMessages(): Promise<OperationResult>;
  copyText(text: string): Promise<OperationResult>;
}
