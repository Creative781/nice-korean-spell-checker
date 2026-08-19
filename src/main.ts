import {
	Plugin,
	PluginSettingTab,
	App,
	Setting,
	MarkdownView,
	Notice,
	TFile,
	TFolder,
	AbstractInputSuggest,
	TextComponent,
} from "obsidian";
import { checkSpelling } from "./spell-check";
import { SpellCheckModal } from "./spell-check-modal";
import { SpellCorrection, SpellEngine } from "./types";
import { stripFrontmatter } from "./text-utils";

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

export default class NiceKoreanSpellChecker extends Plugin {
	settings!: NKSCSettings;

	async onload() {
		await this.loadSettings();

		this.addRibbonIcon("languages", "맞춤법 검사", () => {
			this.runSpellCheck();
		});

		this.addCommand({
			id: "run-spell-check",
			name: "맞춤법 검사 실행",
			callback: () => this.runSpellCheck(),
		});

		this.addSettingTab(new NKSCSettingTab(this.app, this));
	}

	getActiveApiKey(): string {
		return this.settings.engine === "gemini"
			? this.settings.geminiApiKey
			: this.settings.bareunApiKey;
	}

	async runSpellCheck() {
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

		new Notice("맞춤법 검사 중…");

		try {
			const result = await checkSpelling(
				text,
				this.settings.engine,
				apiKey,
				this.settings.geminiModel
			);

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

	async logCorrection(correction: SpellCorrection, appliedText: string) {
		if (!this.settings.enableCorrectionLog) return;

		const folder = this.settings.correctionLogFolder;
		const name = this.settings.correctionLogName;
		if (!name) return;
		const logPath = folder ? `${folder}/${name}` : name;

		const date = new Date().toISOString().slice(0, 10);
		const category = correction.category || "";
		const line = `| ${date} | ${correction.original} | ${appliedText} | ${category} |`;

		let file = this.app.vault.getAbstractFileByPath(logPath);
		if (!file) {
			const header =
				"# 맞춤법 교정 기록\n\n| 날짜 | 원문 | 수정 | 분류 |\n|------|------|------|------|\n";
			await this.app.vault.create(logPath, header + line + "\n");
		} else if (file instanceof TFile) {
			await this.app.vault.process(file, (content) => {
				return content.trimEnd() + "\n" + line + "\n";
			});
		}
	}

	async loadSettings() {
		const data = (await this.loadData()) || {};
		this.settings = Object.assign({}, DEFAULT_SETTINGS, data);

		// migrate old apiKey field
		if (data.apiKey && !data.bareunApiKey) {
			this.settings.bareunApiKey = data.apiKey;
		}

		if (!Array.isArray(this.settings.ignoredWords)) {
			this.settings.ignoredWords = [];
		}
		if (this.settings.engine !== "bareun" && this.settings.engine !== "gemini") {
			this.settings.engine = "bareun";
		}
		if (!GEMINI_MODELS[this.settings.geminiModel]) {
			const migrated =
				DEPRECATED_GEMINI_MODELS[this.settings.geminiModel] ||
				DEFAULT_SETTINGS.geminiModel;
			this.settings.geminiModel = migrated;
			await this.saveSettings();
		}
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}
}

class NKSCSettingTab extends PluginSettingTab {
	plugin: NiceKoreanSpellChecker;

	constructor(app: App, plugin: NiceKoreanSpellChecker) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		containerEl.createEl("h2", { text: "Nice Korean Spell Checker" });

		new Setting(containerEl)
			.setName("맞춤법 검사 엔진")
			.setDesc("바른: 한국어 전용 API (월 5만 어절 무료). Gemini: Google AI API.")
			.addDropdown((dropdown) =>
				dropdown
					.addOption("bareun", "바른 (Bareun.ai)")
					.addOption("gemini", "Gemini")
					.setValue(this.plugin.settings.engine)
					.onChange(async (value) => {
						this.plugin.settings.engine = value as SpellEngine;
						await this.plugin.saveSettings();
						this.display();
					})
			);

		if (this.plugin.settings.engine === "bareun") {
			new Setting(containerEl)
				.setName("Bareun API 키")
				.setDesc(
					"bareun.ai에 가입 후 로그인 → 내정보에서 API 키(koba-...)를 복사하세요."
				)
				.addText((text) =>
					text
						.setPlaceholder("koba-XXXX-...")
						.setValue(this.plugin.settings.bareunApiKey)
						.onChange(async (value) => {
							this.plugin.settings.bareunApiKey = value.trim();
							await this.plugin.saveSettings();
						})
				);
		} else {
			new Setting(containerEl)
				.setName("Gemini API 키")
				.setDesc(
					"aistudio.google.com에서 API 키를 발급받으세요."
				)
				.addText((text) =>
					text
						.setPlaceholder("AIza...")
						.setValue(this.plugin.settings.geminiApiKey)
						.onChange(async (value) => {
							this.plugin.settings.geminiApiKey = value.trim();
							await this.plugin.saveSettings();
						})
				);

			new Setting(containerEl)
				.setName("Gemini 모델")
				.setDesc("맞춤법 검사에 사용할 Gemini 모델")
				.addDropdown((dropdown) => {
					for (const [id, label] of Object.entries(GEMINI_MODELS)) {
						dropdown.addOption(id, label);
					}
					dropdown
						.setValue(this.plugin.settings.geminiModel)
						.onChange(async (value) => {
							this.plugin.settings.geminiModel = value;
							await this.plugin.saveSettings();
						});
				});
		}

		new Setting(containerEl)
			.setName("속성(프론트매터) 제외")
			.setDesc(
				"전체 검사 시 노트 상단의 --- 속성 블록을 제외합니다. 드래그로 선택한 경우에는 선택 영역을 그대로 검사합니다."
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.excludeProperties)
					.onChange(async (value) => {
						this.plugin.settings.excludeProperties = value;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("교정 기록 노트 사용")
			.setDesc(
				"「수정」할 때마다 원문→수정 내역을 노트에 자동 저장합니다."
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.enableCorrectionLog)
					.onChange(async (value) => {
						this.plugin.settings.enableCorrectionLog = value;
						await this.plugin.saveSettings();
						this.display();
					})
			);

		if (this.plugin.settings.enableCorrectionLog) {
			new Setting(containerEl)
				.setName("교정 기록 노트 폴더")
				.setDesc("교정 기록 노트를 저장할 폴더 (비우면 볼트 루트)")
				.addText((text) => {
					text
						.setPlaceholder("예: 부록")
						.setValue(this.plugin.settings.correctionLogFolder);
					new FolderSuggest(this.app, text, async (value) => {
						this.plugin.settings.correctionLogFolder = value.trim();
						await this.plugin.saveSettings();
					});
				});

			new Setting(containerEl)
				.setName("교정 기록 노트 이름")
				.setDesc("저장할 노트 파일 이름")
				.addText((text) =>
					text
						.setPlaceholder("맞춤법 교정 기록.md")
						.setValue(this.plugin.settings.correctionLogName)
						.onChange(async (value) => {
							this.plugin.settings.correctionLogName = value.trim();
							await this.plugin.saveSettings();
						})
				);
		}

		const dictSection = containerEl.createEl("details", {
			cls: "nksc-dict-section",
		});
		const summary = dictSection.createEl("summary");
		const words = this.plugin.settings.ignoredWords;
		summary.setText(`무시 사전 (${words.length}개 등록됨)`);

		dictSection.createEl("p", {
			text: "검사에서 제외할 단어입니다. 맞춤법 검사 중 '무시 사전에 추가' 버튼으로도 등록됩니다.",
			cls: "setting-item-description",
		});

		const addDiv = dictSection.createDiv({ cls: "nksc-dict-add" });
		const addSetting = new Setting(addDiv)
			.setName("단어 추가")
			.addText((text) => text.setPlaceholder("단어 입력"))
			.addButton((btn) =>
				btn.setButtonText("추가").onClick(async () => {
					const input = addSetting.controlEl.querySelector("input");
					const val = input?.value?.trim();
					if (val) {
						await this.plugin.addIgnoredWord(val);
						this.display();
						const details = containerEl.querySelector(
							".nksc-dict-section"
						) as HTMLDetailsElement | null;
						if (details) details.open = true;
					}
				})
			);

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
							.onClick(async () => {
								await this.plugin.removeIgnoredWord(word);
								this.display();
								const details = containerEl.querySelector(
									".nksc-dict-section"
								) as HTMLDetailsElement | null;
								if (details) details.open = true;
							})
					);
			}
		};

		renderList("");
		searchInput.addEventListener("input", () => {
			renderList(searchInput.value.trim());
		});

		containerEl.createEl("p", {
			text: "사용법: 리본 아이콘 또는 명령 팔레트에서 '맞춤법 검사 실행'을 선택하세요.",
			cls: "setting-item-description",
		});
	}
}

class FolderSuggest extends AbstractInputSuggest<string> {
	private textComponent: TextComponent;
	private onSelect: (value: string) => void;

	constructor(
		app: App,
		textComponent: TextComponent,
		onSelect: (value: string) => void
	) {
		super(app, textComponent.inputEl);
		this.textComponent = textComponent;
		this.onSelect = onSelect;
	}

	getSuggestions(query: string): string[] {
		const lowerQuery = query.toLowerCase();
		const folders: string[] = [];
		this.app.vault.getAllLoadedFiles().forEach((f) => {
			if (f instanceof TFolder && f.path !== "/") {
				if (f.path.toLowerCase().includes(lowerQuery)) {
					folders.push(f.path);
				}
			}
		});
		folders.sort((a, b) => a.localeCompare(b));
		return folders.slice(0, 20);
	}

	renderSuggestion(value: string, el: HTMLElement): void {
		el.setText(value);
	}

	selectSuggestion(value: string): void {
		this.textComponent.setValue(value);
		this.onSelect(value);
		this.close();
	}
}
