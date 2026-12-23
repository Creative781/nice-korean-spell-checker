import {
	Plugin,
	PluginSettingTab,
	App,
	Setting,
	MarkdownView,
	Notice,
	TFile,
	TFolder,
	TextComponent,
	FuzzySuggestModal,
	normalizePath,
	requireApiVersion,
	type SettingDefinitionItem,
} from "obsidian";
import { checkSpelling } from "./spell-check";
import { SpellCheckModal } from "./spell-check-modal";
import { SpellCorrection, SpellEngine } from "./types";
import {
	escapeTableCell,
	formatLocalDate,
	stripFrontmatter,
} from "./text-utils";

const GEMINI_MODELS: Record<string, string> = {
	"gemini-3.6-flash": "Gemini 3.6 Flash (권장)",
	"gemini-3.5-flash": "Gemini 3.5 Flash",
	"gemini-3.5-flash-lite": "Gemini 3.5 Flash Lite (가벼움)",
	"gemini-3.1-flash-lite": "Gemini 3.1 Flash Lite",
};

const DEPRECATED_GEMINI_MODELS: Record<string, string> = {
	"gemini-2.0-flash": "gemini-3.6-flash",
	"gemini-2.0-flash-lite": "gemini-3.5-flash-lite",
	"gemini-2.5-flash": "gemini-3.6-flash",
	"gemini-1.5-flash": "gemini-3.5-flash",
	"gemini-1.5-pro": "gemini-3.6-flash",
};

export interface NKSCSettings {
	engine: SpellEngine;
	bareunApiKey: string;
	geminiApiKey: string;
	geminiModel: string;
	excludeProperties: boolean;
	enableCorrectionLog: boolean;
	correctionLogFolder: string;
	correctionLogName: string;
	ignoredWords: string[];
}

export const DEFAULT_SETTINGS: NKSCSettings = {
	engine: "bareun",
	bareunApiKey: "",
	geminiApiKey: "",
	geminiModel: "gemini-3.6-flash",
	excludeProperties: true,
	enableCorrectionLog: true,
	correctionLogFolder: "",
	correctionLogName: "맞춤법 교정 기록.md",
	ignoredWords: [],
};

function showCheckingNotice(): { hide: () => void } {
	const frames = [
		"맞춤법 검사 중 ⠋",
		"맞춤법 검사 중 ⠙",
		"맞춤법 검사 중 ⠹",
		"맞춤법 검사 중 ⠸",
		"맞춤법 검사 중 ⠼",
		"맞춤법 검사 중 ⠴",
		"맞춤법 검사 중 ⠦",
		"맞춤법 검사 중 ⠧",
		"맞춤법 검사 중 ⠇",
		"맞춤법 검사 중 ⠏",
	];
	let frame = 0;
	const notice = new Notice(frames[0], 0);
	const timer = window.setInterval(() => {
		frame = (frame + 1) % frames.length;
		notice.setMessage(frames[frame]);
	}, 120);
	return {
		hide: () => {
			window.clearInterval(timer);
			notice.hide();
		},
	};
}

export default class NiceKoreanSpellChecker extends Plugin {
	settings!: NKSCSettings;
	private isChecking = false;
	private logQueue: Promise<void> = Promise.resolve();

	async onload() {
		await this.loadSettings();

		this.addRibbonIcon("languages", "맞춤법 검사", () => {
			void this.runSpellCheck();
		});

		this.addCommand({
			id: "run-spell-check",
			name: "맞춤법 검사 실행",
			callback: () => {
				void this.runSpellCheck();
			},
		});

		this.addSettingTab(new NKSCSettingTab(this.app, this));
	}

	getActiveApiKey(): string {
		return this.settings.engine === "gemini"
			? this.settings.geminiApiKey
			: this.settings.bareunApiKey;
	}

	async runSpellCheck() {
		if (this.isChecking) {
			new Notice("이미 맞춤법을 검사하고 있습니다.");
			return;
		}

		const apiKey = this.getActiveApiKey();
		if (!apiKey) {
			const label =
				this.settings.engine === "gemini" ? "Gemini" : "Bareun";
			new Notice(`${label} API 키가 설정되지 않았습니다. 설정에서 입력해주세요.`);
			return;
		}

		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!view) {
			new Notice("열린 마크다운 노트가 없습니다.");
			return;
		}

		const editor = view.editor;
		const file = view.file;
		const selection = editor.getSelection();
		let text = selection || editor.getValue();
		let baseOffset = selection
			? editor.posToOffset(editor.getCursor("from"))
			: 0;

		if (!selection && this.settings.excludeProperties) {
			const { body, bodyOffset } = stripFrontmatter(text);
			text = body;
			baseOffset = bodyOffset;
		}

		if (!text.trim()) {
			new Notice("검사할 본문이 없습니다.");
			return;
		}

		this.isChecking = true;
		const progress = showCheckingNotice();

		try {
			const result = await checkSpelling(
				text,
				this.settings.engine,
				apiKey,
				this.settings.geminiModel
			);

			if (view.file !== file) {
				new Notice("검사 중에 다른 노트로 이동하여 결과를 표시하지 않습니다.");
				return;
			}

			let corrections = result.corrections;

			if (this.settings.ignoredWords.length > 0) {
				const ignored = new Set(this.settings.ignoredWords);
				corrections = corrections.filter(
					(c) => !ignored.has(c.original)
				);
			}

			if (corrections.length === 0) {
				new Notice("맞춤법 오류가 없습니다!");
				return;
			}

			if (baseOffset > 0) {
				for (const c of corrections) {
					c.beginOffset += baseOffset;
				}
			}

			new Notice(`${corrections.length}개의 교정 항목을 찾았습니다.`);
			new SpellCheckModal(
				this.app,
				corrections,
				editor,
				this
			).open();
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			new Notice(`맞춤법 검사 오류: ${msg}`);
		} finally {
			progress.hide();
			this.isChecking = false;
		}
	}

	async addIgnoredWord(word: string) {
		if (!this.settings.ignoredWords.includes(word)) {
			this.settings.ignoredWords.push(word);
			await this.saveSettings();
		}
	}

	async removeIgnoredWord(word: string) {
		this.settings.ignoredWords = this.settings.ignoredWords.filter(
			(w) => w !== word
		);
		await this.saveSettings();
	}

	/** 기록 실패가 교정 흐름을 막지 않도록 순서대로 처리하고 오류는 알림으로만 보여 준다. */
	logCorrection(correction: SpellCorrection, appliedText: string): Promise<void> {
		this.logQueue = this.logQueue
			.then(() => this.writeCorrectionLog(correction, appliedText))
			.catch((err: unknown) => {
				const msg = err instanceof Error ? err.message : String(err);
				new Notice(`교정 기록을 저장하지 못했습니다: ${msg}`);
			});
		return this.logQueue;
	}

	private async writeCorrectionLog(
		correction: SpellCorrection,
		appliedText: string
	): Promise<void> {
		if (!this.settings.enableCorrectionLog) return;

		const { vault } = this.app;
		const name = this.settings.correctionLogName.trim();
		if (!name) return;
		const fileName = name.toLowerCase().endsWith(".md") ? name : `${name}.md`;
		const logPath = normalizePath(
			`${this.settings.correctionLogFolder}/${fileName}`
		);

		const cells = [
			formatLocalDate(new Date()),
			correction.original,
			appliedText,
			correction.category || "",
		].map(escapeTableCell);
		const line = `| ${cells.join(" | ")} |`;

		const file = vault.getAbstractFileByPath(logPath);
		if (file instanceof TFile) {
			await vault.process(
				file,
				(content) => content.replace(/\s+$/, "") + "\n" + line + "\n"
			);
			return;
		}
		if (file) {
			throw new Error(`같은 이름의 폴더가 있습니다 (${logPath})`);
		}

		const slash = logPath.lastIndexOf("/");
		const folderPath = slash > 0 ? logPath.slice(0, slash) : "";
		if (folderPath && !vault.getAbstractFileByPath(folderPath)) {
			await vault.createFolder(folderPath);
		}
		const header =
			"# 맞춤법 교정 기록\n\n| 날짜 | 원문 | 수정 | 분류 |\n|------|------|------|------|\n";
		await vault.create(logPath, header + line + "\n");
	}

	async loadSettings() {
		type StoredSettings = Partial<NKSCSettings> & { apiKey?: string };
		const data = ((await this.loadData()) ?? {}) as StoredSettings;
		// 예전 버전의 apiKey는 bareunApiKey로 옮긴 뒤 남겨 두지 않는다.
		const { apiKey: legacyApiKey, ...stored } = data;
		this.settings = Object.assign({}, DEFAULT_SETTINGS, stored);
		let needsSave = false;

		if (legacyApiKey !== undefined) {
			// 사용자가 새 키를 일부러 비운 경우("")에는 되살리지 않는다.
			if (stored.bareunApiKey === undefined) {
				this.settings.bareunApiKey = legacyApiKey;
			}
			needsSave = true;
		}

		this.settings.ignoredWords = Array.isArray(this.settings.ignoredWords)
			? [...this.settings.ignoredWords]
			: [];
		if (this.settings.engine !== "bareun" && this.settings.engine !== "gemini") {
			this.settings.engine = "bareun";
		}
		if (!GEMINI_MODELS[this.settings.geminiModel]) {
			this.settings.geminiModel =
				DEPRECATED_GEMINI_MODELS[this.settings.geminiModel] ||
				DEFAULT_SETTINGS.geminiModel;
			needsSave = true;
		}
		if (needsSave) await this.saveSettings();
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}
}

interface SettingRow {
	name: string;
	desc: string;
	visible?: () => boolean;
	render: (setting: Setting) => void;
}

class NKSCSettingTab extends PluginSettingTab {
	plugin: NiceKoreanSpellChecker;
	private dictionaryOpen = false;

	private static readonly SEARCH_ALIASES = [
		"Nice Korean Spell Checker",
		"맞춤법",
		"spell check",
		"Bareun",
		"Gemini",
		"바른",
	];

	constructor(app: App, plugin: NiceKoreanSpellChecker) {
		super(app, plugin);
		this.plugin = plugin;
	}

	/** 옵시디안 1.13 이상의 설정 화면. */
	getSettingDefinitions(): SettingDefinitionItem[] {
		const aliases = NKSCSettingTab.SEARCH_ALIASES;
		const { settings } = this.plugin;
		return [
			...this.getRows().map((row) => ({ ...row, aliases })),
			{
				name: "무시 사전에 단어 추가",
				desc: "검사에서 제외할 단어입니다. 맞춤법 검사 중 '무시 사전에 추가' 버튼으로도 등록됩니다.",
				aliases,
				render: (setting: Setting) => this.buildAddWordSetting(setting),
			},
			{
				type: "list",
				heading: `무시 사전 (${settings.ignoredWords.length}개 등록됨)`,
				emptyState: "등록된 단어가 없습니다.",
				search: {
					placeholder: "단어 검색…",
					match: (def, query) => def.name.includes(query.trim()),
				},
				items: settings.ignoredWords.map((word) => ({ name: word })),
				onDelete: (index) => {
					const word = settings.ignoredWords[index];
					if (word !== undefined) void this.removeWord(word);
				},
			},
		];
	}

	/** 옵시디안 1.13 미만에서만 쓰이는 설정 화면. */
	display(): void {
		this.renderLegacy();
	}

	private refresh(): void {
		if (requireApiVersion("1.13.0")) {
			this.update();
		} else {
			this.renderLegacy();
		}
	}

	private renderLegacy(): void {
		const { containerEl } = this;
		containerEl.empty();

		for (const row of this.getRows()) {
			if (row.visible && !row.visible()) continue;
			row.render(
				new Setting(containerEl).setName(row.name).setDesc(row.desc)
			);
		}

		this.renderIgnoreDictionary(containerEl);

		containerEl.createEl("p", {
			text: "사용법: 리본 아이콘 또는 명령 팔레트에서 '맞춤법 검사 실행'을 선택하세요.",
			cls: "setting-item-description",
		});
	}

	/** 두 설정 화면이 함께 쓰는 항목. */
	private getRows(): SettingRow[] {
		const { settings } = this.plugin;
		const isGemini = () => settings.engine === "gemini";
		const isLogEnabled = () => settings.enableCorrectionLog;
		return [
			{
				name: "맞춤법 검사 엔진",
				desc: "바른: 한국어 전용 API (월 2만 어절 무료). Gemini: Google AI API.",
				render: (setting) => this.buildEngineSetting(setting),
			},
			{
				name: "Bareun API 키",
				desc: "bareun.ai에 가입 후 로그인 → 내정보에서 API 키(koba-...)를 복사하세요.",
				visible: () => !isGemini(),
				render: (setting) => this.buildBareunKeySetting(setting),
			},
			{
				name: "Gemini API 키",
				desc: "aistudio.google.com에서 API 키를 발급받으세요.",
				visible: isGemini,
				render: (setting) => this.buildGeminiKeySetting(setting),
			},
			{
				name: "Gemini 모델",
				desc: "맞춤법 검사에 사용할 Gemini 모델",
				visible: isGemini,
				render: (setting) => this.buildGeminiModelSetting(setting),
			},
			{
				name: "속성(프론트매터) 제외",
				desc: "전체 검사 시 노트 상단의 --- 속성 블록을 제외합니다. 드래그로 선택한 경우에는 선택 영역을 그대로 검사합니다.",
				render: (setting) => this.buildExcludePropertiesSetting(setting),
			},
			{
				name: "교정 기록 노트 사용",
				desc: "「수정」할 때마다 원문→수정 내역을 노트에 자동 저장합니다.",
				render: (setting) => this.buildEnableLogSetting(setting),
			},
			{
				name: "교정 기록 노트 폴더",
				desc: "교정 기록 노트를 저장할 폴더. 텍스트 입력 또는 「폴더 선택」으로 지정 (비우면 볼트 루트).",
				visible: isLogEnabled,
				render: (setting) => this.buildCorrectionLogFolderSetting(setting),
			},
			{
				name: "교정 기록 노트 이름",
				desc: "저장할 노트 파일 이름",
				visible: isLogEnabled,
				render: (setting) => this.buildCorrectionLogNameSetting(setting),
			},
		];
	}

	private buildExcludePropertiesSetting(setting: Setting): void {
		setting.addToggle((toggle) =>
			toggle
				.setValue(this.plugin.settings.excludeProperties)
				.onChange((value) => {
					this.plugin.settings.excludeProperties = value;
					void this.plugin.saveSettings();
				})
		);
	}

	private buildEnableLogSetting(setting: Setting): void {
		setting.addToggle((toggle) =>
			toggle
				.setValue(this.plugin.settings.enableCorrectionLog)
				.onChange((value) => {
					void (async () => {
						this.plugin.settings.enableCorrectionLog = value;
						await this.plugin.saveSettings();
						this.refresh();
					})();
				})
		);
	}

	private buildAddWordSetting(setting: Setting): void {
		let input: TextComponent | undefined;
		setting
			.addText((text) => {
				input = text;
				text.setPlaceholder("단어 입력");
			})
			.addButton((btn) =>
				btn.setButtonText("추가").onClick(() => {
					const word = input?.getValue().trim();
					if (word) void this.addWord(word);
				})
			);
	}

	private async addWord(word: string): Promise<void> {
		await this.plugin.addIgnoredWord(word);
		this.refresh();
	}

	private async removeWord(word: string): Promise<void> {
		await this.plugin.removeIgnoredWord(word);
		this.refresh();
	}

	private buildEngineSetting(setting: Setting): void {
		setting.addDropdown((dropdown) =>
			dropdown
				.addOption("bareun", "바른 (Bareun.ai)")
				.addOption("gemini", "Gemini")
				.setValue(this.plugin.settings.engine)
				.onChange((value) => {
					void (async () => {
						this.plugin.settings.engine = value as SpellEngine;
						await this.plugin.saveSettings();
						this.refresh();
					})();
				})
		);
	}

	private buildBareunKeySetting(setting: Setting): void {
		setting.addText((text) =>
			text
				.setPlaceholder("koba-XXXX-...")
				.setValue(this.plugin.settings.bareunApiKey)
				.onChange((value) => {
					void (async () => {
						this.plugin.settings.bareunApiKey = value.trim();
						await this.plugin.saveSettings();
					})();
				})
		);
	}

	private buildGeminiKeySetting(setting: Setting): void {
		setting.addText((text) =>
			text
				.setPlaceholder("AIza...")
				.setValue(this.plugin.settings.geminiApiKey)
				.onChange((value) => {
					void (async () => {
						this.plugin.settings.geminiApiKey = value.trim();
						await this.plugin.saveSettings();
					})();
				})
		);
	}

	private buildGeminiModelSetting(setting: Setting): void {
		setting.addDropdown((dropdown) => {
			dropdown.addOptions(GEMINI_MODELS);
			dropdown
				.setValue(this.plugin.settings.geminiModel)
				.onChange((value) => {
					void (async () => {
						this.plugin.settings.geminiModel = value;
						await this.plugin.saveSettings();
					})();
				});
		});
	}

	private buildCorrectionLogFolderSetting(setting: Setting): void {
		let textComp!: TextComponent;
		setting
			.addText((text) => {
				textComp = text;
				text
					.setPlaceholder("예: 부록")
					.setValue(this.plugin.settings.correctionLogFolder)
					.onChange((value) => {
						void (async () => {
							this.plugin.settings.correctionLogFolder = value.trim();
							await this.plugin.saveSettings();
						})();
					});
			})
			.addButton((btn) =>
				btn.setButtonText("폴더 선택").onClick(() => {
					new FolderSuggestModal(this.app, (folder) => {
						const path =
							folder.path === "/" ? "" : folder.path;
						this.plugin.settings.correctionLogFolder = path;
						textComp.setValue(path);
						void this.plugin.saveSettings();
					}).open();
				})
			);
	}

	private buildCorrectionLogNameSetting(setting: Setting): void {
		setting.addText((text) =>
			text
				.setPlaceholder("맞춤법 교정 기록.md")
				.setValue(this.plugin.settings.correctionLogName)
				.onChange((value) => {
					void (async () => {
						this.plugin.settings.correctionLogName = value.trim();
						await this.plugin.saveSettings();
					})();
				})
		);
	}

	private renderIgnoreDictionary(containerEl: HTMLElement): void {
		const dictSection = containerEl.createEl("details", {
			cls: "nksc-dict-section",
		});
		dictSection.open = this.dictionaryOpen;
		dictSection.addEventListener("toggle", () => {
			this.dictionaryOpen = dictSection.open;
		});
		const summary = dictSection.createEl("summary");
		const words = this.plugin.settings.ignoredWords;
		summary.setText(`무시 사전 (${words.length}개 등록됨)`);

		dictSection.createEl("p", {
			text: "검사에서 제외할 단어입니다. 맞춤법 검사 중 '무시 사전에 추가' 버튼으로도 등록됩니다.",
			cls: "setting-item-description",
		});

		const addDiv = dictSection.createDiv({ cls: "nksc-dict-add" });
		this.buildAddWordSetting(new Setting(addDiv).setName("단어 추가"));

		const searchDiv = dictSection.createDiv({ cls: "nksc-dict-search" });
		const searchInput = searchDiv.createEl("input", {
			type: "text",
			placeholder: "단어 검색…",
			cls: "nksc-search-input",
		});

		const listEl = dictSection.createDiv({ cls: "nksc-dict-list" });

		const renderList = (filter: string) => {
			listEl.empty();
			const filtered = filter
				? words.filter((w) => w.includes(filter))
				: words;
			if (filtered.length === 0) {
				listEl.createEl("p", {
					text: filter
						? "검색 결과가 없습니다."
						: "등록된 단어가 없습니다.",
					cls: "setting-item-description",
				});
				return;
			}
			for (const word of filtered) {
				new Setting(listEl)
					.setName(word)
					.addButton((btn) =>
						btn
							.setIcon("trash")
							.setTooltip("삭제")
							.onClick(() => void this.removeWord(word))
					);
			}
		};

		renderList("");
		searchInput.addEventListener("input", () => {
			renderList(searchInput.value.trim());
		});
	}
}

function collectVaultFolders(root: TFolder): TFolder[] {
	const folders: TFolder[] = [];
	const walk = (folder: TFolder) => {
		folders.push(folder);
		for (const child of folder.children) {
			if (child instanceof TFolder) walk(child);
		}
	};
	walk(root);
	return folders;
}

class FolderSuggestModal extends FuzzySuggestModal<TFolder> {
	private onSelect: (folder: TFolder) => void;
	private folders: TFolder[];

	constructor(app: App, onSelect: (folder: TFolder) => void) {
		super(app);
		this.onSelect = onSelect;
		this.folders = collectVaultFolders(app.vault.getRoot());
	}

	getItems(): TFolder[] {
		return this.folders;
	}

	getItemText(item: TFolder): string {
		return item.path || "(볼트 루트)";
	}

	onChooseItem(item: TFolder): void {
		this.onSelect(item);
	}
}
