import { App, Modal, Notice, Editor } from "obsidian";
import { SpellCorrection } from "./types";
import type NiceKoreanSpellChecker from "./main";

export class SpellCheckModal extends Modal {
	private corrections: SpellCorrection[];
	private currentIndex: number;
	private editor: Editor;
	private plugin: NiceKoreanSpellChecker;
	/** 적용한 교정의 순번 → 그로 인해 달라진 글자 수 */
	private appliedDeltas = new Map<number, number>();
	private isDone = false;

	private categoryEl!: HTMLElement;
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
	}

	onOpen() {
		const { contentEl, modalEl } = this;
		modalEl.addClass("nksc-modal");

		this.categoryEl = contentEl.createDiv({ cls: "nksc-title" });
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
			this.applyCorrection();
		});

		this.renderCurrent();

		this.scope.register([], "ArrowRight", () => {
			if (!this.isDone && !this.isEditingRevision()) {
				this.skip();
				return false;
			}
		});
		this.scope.register([], "ArrowLeft", () => {
			if (!this.isDone && !this.isEditingRevision()) {
				this.goBack();
				return false;
			}
		});
		this.scope.register([], "Enter", (evt) => {
			// 한글 조합을 끝내는 Enter는 교정 적용으로 보지 않는다.
			if (evt.isComposing) return;
			if (this.isDone) {
				this.close();
			} else if (!evt.repeat) {
				this.applyCorrection();
			}
			return false;
		});
	}

	private isEditingRevision(): boolean {
		return activeDocument.activeElement === this.revisedInput;
	}

	/** 앞에서 적용한 교정만큼 밀린 현재 본문 위치. */
	private positionOf(index: number): number {
		let pos = this.corrections[index].beginOffset;
		this.appliedDeltas.forEach((delta, applied) => {
			if (applied < index) pos += delta;
		});
		return pos;
	}

	private renderCurrent() {
		if (this.currentIndex >= this.corrections.length) {
			this.showDone();
			return;
		}

		const c = this.corrections[this.currentIndex];
		const total = this.corrections.length;

		this.categoryEl.setText(`${categoryIcon(c.category)} ${categoryLabel(c.category)}`);
		this.counterEl.setText(`맞춤법 검사 ${this.currentIndex + 1}/${total}`);

		this.originalEl.setText(c.original);
		this.revisedInput.value = c.revised;
		this.commentEl.setText(c.comment);

		const pos = this.positionOf(this.currentIndex);
		this.renderContext(c, pos);
		this.scrollEditorTo(pos);
	}

	private renderContext(c: SpellCorrection, pos: number) {
		const fullText = this.editor.getValue();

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
		const pos = this.editor.offsetToPos(
			Math.min(offset, this.editor.getValue().length)
		);
		this.editor.setCursor(pos);
		this.editor.scrollIntoView({ from: pos, to: pos }, true);
	}

	private applyCorrection() {
		if (this.currentIndex >= this.corrections.length) return;

		const index = this.currentIndex;
		const c = this.corrections[index];
		const pos = this.positionOf(index);
		const actual = this.editor.getValue().slice(pos, pos + c.length);

		if (actual !== c.original) {
			new Notice("본문이 변경되어 이 교정을 건너뜁니다.");
			this.skip();
			return;
		}

		const replacement = this.revisedInput.value;
		this.editor.replaceRange(
			replacement,
			this.editor.offsetToPos(pos),
			this.editor.offsetToPos(pos + c.length)
		);
		this.appliedDeltas.set(index, replacement.length - c.length);
		void this.plugin.logCorrection(c, replacement);
		this.skip();
	}

	private async addToDict() {
		if (this.currentIndex >= this.corrections.length) return;

		const { original } = this.corrections[this.currentIndex];
		this.skip();
		await this.plugin.addIgnoredWord(original);
		new Notice(`"${original}" → 무시 사전에 추가됨`);
	}

	/** 이미 적용한 항목은 건너뛰고 다음 항목을 보여 준다. */
	private skip() {
		do {
			this.currentIndex++;
		} while (this.appliedDeltas.has(this.currentIndex));
		this.renderCurrent();
	}

	private goBack() {
		let index = this.currentIndex - 1;
		while (index >= 0 && this.appliedDeltas.has(index)) index--;
		if (index < 0) return;
		this.currentIndex = index;
		this.renderCurrent();
	}

	private showDone() {
		const { contentEl } = this;
		this.isDone = true;
		contentEl.empty();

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
