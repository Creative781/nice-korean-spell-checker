import { App, Modal, Notice, Editor } from "obsidian";
import { SpellCorrection } from "./types";
import type NiceKoreanSpellChecker from "./main";

export class SpellCheckModal extends Modal {
	private corrections: SpellCorrection[];
	private currentIndex: number;
	private editor: Editor;
	private plugin: NiceKoreanSpellChecker;
	private appliedOffsetShift: number;

	private titleEl!: HTMLElement;
	private contextEl!: HTMLElement;
	private originalEl!: HTMLElement;
	private revisedInput!: HTMLInputElement;
	private commentEl!: HTMLElement;
	private counterEl!: HTMLElement;

	constructor(
		app: App,
		corrections: SpellCorrection[],
		editor: Editor,
		plugin: NiceKoreanSpellChecker
	) {
		super(app);
		this.corrections = corrections;
		this.editor = editor;
		this.plugin = plugin;
		this.currentIndex = 0;
		this.appliedOffsetShift = 0;
	}

	onOpen() {
		const { contentEl, modalEl } = this;
		modalEl.addClass("nksc-modal");

		this.titleEl = contentEl.createDiv({ cls: "nksc-title" });
		this.counterEl = contentEl.createDiv({ cls: "nksc-counter" });

		const previewContainer = contentEl.createDiv({ cls: "nksc-preview" });
		this.contextEl = previewContainer.createDiv({ cls: "nksc-context" });

		const correctionBox = contentEl.createDiv({ cls: "nksc-correction-box" });

		const originalRow = correctionBox.createDiv({ cls: "nksc-row" });
		originalRow.createSpan({ cls: "nksc-label", text: "원문" });
		this.originalEl = originalRow.createSpan({ cls: "nksc-original" });

		const arrowRow = correctionBox.createDiv({ cls: "nksc-arrow" });
		arrowRow.setText("↓");

		const revisedRow = correctionBox.createDiv({ cls: "nksc-row" });
		revisedRow.createSpan({ cls: "nksc-label", text: "수정" });
		this.revisedInput = revisedRow.createEl("input", {
			cls: "nksc-revised-input",
			type: "text",
		});

		this.commentEl = correctionBox.createDiv({ cls: "nksc-comment" });

		const buttonRow = contentEl.createDiv({ cls: "nksc-buttons" });

		const dictBtn = buttonRow.createEl("button", {
			text: "무시 사전에 추가",
			cls: "nksc-btn-dict",
		});
		dictBtn.addEventListener("click", () => {
			void this.addToDict();
		});
		dictBtn.title = "다음 검사부터 이 단어를 무시합니다";

		const skipBtn = buttonRow.createEl("button", { text: "넘기기" });
		skipBtn.addEventListener("click", () => this.skip());

		const applyBtn = buttonRow.createEl("button", {
			text: "수정",
			cls: "mod-cta",
		});
		applyBtn.addEventListener("click", () => {
			void this.applyCorrection();
		});

		this.renderCurrent();

		this.scope.register([], "ArrowRight", () => {
			if (document.activeElement !== this.revisedInput) {
				this.skip();
				return false;
			}
		});
		this.scope.register([], "ArrowLeft", () => {
			if (document.activeElement !== this.revisedInput) {
				this.goBack();
				return false;
			}
		});
		this.scope.register([], "Enter", () => {
			void this.applyCorrection();
			return false;
		});
	}

	private renderCurrent() {
		if (this.currentIndex >= this.corrections.length) {
			this.showDone();
			return;
		}

		const c = this.corrections[this.currentIndex];
		const total = this.corrections.length;

		this.titleEl.setText(`${categoryIcon(c.category)} ${categoryLabel(c.category)}`);
		this.counterEl.setText(`맞춤법 검사 ${this.currentIndex + 1}/${total}`);

		this.originalEl.setText(c.original);
		this.revisedInput.value = c.revised;
		this.commentEl.setText(c.comment);

		this.renderContext(c);
		this.scrollEditorTo(c.beginOffset + this.appliedOffsetShift);
	}

	private renderContext(c: SpellCorrection) {
		const fullText = this.editor.getValue();
		const pos = c.beginOffset + this.appliedOffsetShift;

		let lineStart = pos;
		let linesBack = 0;
		while (lineStart > 0 && linesBack < 3) {
			lineStart--;
			if (fullText[lineStart] === "\n") linesBack++;
		}
		if (lineStart > 0) lineStart++;

		let lineEnd = pos + c.length;
		let linesForward = 0;
		while (lineEnd < fullText.length && linesForward < 3) {
			if (fullText[lineEnd] === "\n") linesForward++;
			lineEnd++;
		}

		const before = fullText.slice(lineStart, pos);
		const target = fullText.slice(pos, pos + c.length);
		const after = fullText.slice(pos + c.length, lineEnd);

		this.contextEl.empty();
		this.appendTextWithNewlines(this.contextEl, before);
		const highlight = this.contextEl.createSpan({ cls: "nksc-highlight" });
		highlight.setText(target);
		this.appendTextWithNewlines(this.contextEl, after);

		window.requestAnimationFrame(() => {
			highlight.scrollIntoView({ block: "center", behavior: "smooth" });
		});
	}

	private appendTextWithNewlines(container: HTMLElement, text: string) {
		const parts = text.split("\n");
		for (let i = 0; i < parts.length; i++) {
			if (i > 0) container.createEl("br");
			if (parts[i]) container.createSpan({ text: parts[i] });
		}
	}

	private scrollEditorTo(offset: number) {
		const text = this.editor.getValue();
		let line = 0;
		let ch = 0;
		for (let i = 0; i < offset && i < text.length; i++) {
			if (text[i] === "\n") {
				line++;
				ch = 0;
			} else {
				ch++;
			}
		}
		this.editor.setCursor({ line, ch });
		this.editor.scrollIntoView(
			{ from: { line, ch }, to: { line, ch } },
			true
		);
	}

	private async applyCorrection() {
		if (this.currentIndex >= this.corrections.length) return;

		const c = this.corrections[this.currentIndex];
		const pos = c.beginOffset + this.appliedOffsetShift;

		const text = this.editor.getValue();
		const actual = text.slice(pos, pos + c.length);

		if (actual !== c.original) {
			new Notice("본문이 변경되어 이 교정을 건너뜁니다.");
			this.currentIndex++;
			this.renderCurrent();
			return;
		}

		const replacement = this.revisedInput.value;
		const before = text.slice(0, pos);
		const after = text.slice(pos + c.length);
		this.editor.setValue(before + replacement + after);

		this.appliedOffsetShift += replacement.length - c.length;

		await this.plugin.logCorrection(c, replacement);

		this.currentIndex++;
		this.renderCurrent();
	}

	private async addToDict() {
		if (this.currentIndex >= this.corrections.length) return;

		const c = this.corrections[this.currentIndex];
		await this.plugin.addIgnoredWord(c.original);
		new Notice(`"${c.original}" → 무시 사전에 추가됨`);
		this.currentIndex++;
		this.renderCurrent();
	}

	private skip() {
		this.currentIndex++;
		this.renderCurrent();
	}

	private goBack() {
		if (this.currentIndex > 0) {
			this.currentIndex--;
			this.renderCurrent();
		}
	}

	private showDone() {
		const { contentEl, modalEl } = this;
		contentEl.empty();
		modalEl.addClass("nksc-modal");

		const doneEl = contentEl.createDiv({ cls: "nksc-done" });
		doneEl.createEl("h3", { text: "맞춤법 검사 완료" });
		doneEl.createEl("p", {
			text: `총 ${this.corrections.length}개의 항목을 검토했습니다.`,
		});

		const closeBtn = contentEl.createEl("button", {
			text: "닫기",
			cls: "mod-cta",
		});
		closeBtn.addEventListener("click", () => this.close());
	}

	onClose() {
		this.contentEl.empty();
	}
}

function categoryIcon(cat: string): string {
	const icons: Record<string, string> = {
		GRAMMER: "✏️",
		SPACING: "↔️",
		WORD: "📝",
		STANDARD: "📖",
		TYPO: "🔤",
		FOREIGN_WORD: "🌐",
		CONFUSABLE_WORDS: "🔀",
	};
	return icons[cat] || "✏️";
}

function categoryLabel(cat: string): string {
	const labels: Record<string, string> = {
		GRAMMER: "맞춤법/어법 오류",
		SPACING: "띄어쓰기 오류",
		WORD: "단어 규칙 오류",
		STANDARD: "표준어 오류",
		TYPO: "오탈자",
		FOREIGN_WORD: "외래어 표기 오류",
		CONFUSABLE_WORDS: "혼동어 오류",
	};
	return labels[cat] || "맞춤법 교정";
}
