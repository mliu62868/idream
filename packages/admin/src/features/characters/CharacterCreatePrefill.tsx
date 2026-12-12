"use client";

// SPEC: 创建向导第一步顶部的预填入口（一句话灵感 / 模板）与第二步的可选标签。
// INTENT: 都是可跳过的助手：失败就地提示，不动草稿，也不阻止继续创建。
import { Loader2, Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { CharacterProjectDraft, ContentTemplate } from "@idream/shared/admin";
import { apiGet } from "@/components/admin/api";
import { useAdminI18n } from "@/components/admin/i18n";
import { operatorErrorCopy } from "@/components/admin/ui/request-error-copy";
import { RequestErrorDetails } from "@/components/admin/ui/RequestErrorDetails";
import { WorkspaceButton, fieldClass } from "@/features/operations/WorkspaceUi";
import { adminV2Operation } from "@/lib/admin-v2-operation";
import {
  assistSuggestion,
  templateSuggestion,
  type CharacterDraftFillResult,
  type CharacterDraftSuggestion,
} from "./character-create-prefill";
import { MAX_CHARACTER_TAGS } from "./CharacterTagsPanel";

type Notice = { source: string; filled: string[]; kept: string[]; partial: boolean };

export function CharacterCreatePrefill({
  gender,
  style,
  initialTemplateId,
  onApply,
  onInitialTemplateConsumed,
}: {
  gender: CharacterProjectDraft["persona"]["gender"];
  style: CharacterProjectDraft["visualDirection"]["style"];
  initialTemplateId: string | null;
  onApply: (suggestion: CharacterDraftSuggestion) => CharacterDraftFillResult;
  onInitialTemplateConsumed: () => void;
}) {
  const { t } = useAdminI18n();
  const [seed, setSeed] = useState("");
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<{ message: string; cause?: unknown } | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [templates, setTemplates] = useState<ContentTemplate[] | null>(null);
  const [templatesError, setTemplatesError] = useState(false);
  const ideaInput = useRef<HTMLInputElement>(null);
  const templateOnMount = useRef(initialTemplateId);
  const [templateRetry, setTemplateRetry] = useState(0);
  const applyRef = useRef(onApply);
  const consumedRef = useRef(onInitialTemplateConsumed);
  useEffect(() => {
    applyRef.current = onApply;
    consumedRef.current = onInitialTemplateConsumed;
  });

  function report(source: string, result: CharacterDraftFillResult, partial = false) {
    setNotice({ source, filled: result.filled, kept: result.kept, partial });
  }

  useEffect(() => {
    let current = true;
    const requested = templateOnMount.current;
    void adminV2Operation("GET /api/v2/admin/characters/creation-templates", {})
      .then((page) => {
        if (!current) return;
        setTemplates([...page.items]);
        if (!requested) return;
        const template = page.items.find((item) => item.id === requested);
        if (!template) {
          setFailure({ message: "That template is not available. You can still fill this in yourself." });
          return;
        }
        report(template.name, applyRef.current(templateSuggestion(template)));
      })
      .catch((cause: unknown) => {
        if (!current) return;
        setTemplatesError(true);
        if (requested) setFailure({ message: "The template could not be loaded. You can still fill this in yourself.", cause });
      })
      .finally(() => {
        if (!current || !requested) return;
        templateOnMount.current = null;
        consumedRef.current();
      });
    return () => { current = false; };
  }, [templateRetry]);

  async function generate() {
    const text = seed.trim();
    if (text.length < 3 || pending) return;
    setPending(true);
    setFailure(null);
    setNotice(null);
    try {
      const result = await adminV2Operation("POST /api/v2/admin/content/character-assist", {
        body: {
          seed: text,
          gender,
          style,
          includeNameIdeas: true,
          includeVisualDirection: true,
        },
      });
      // 运营已切到下一步、放弃草稿或开始提交，旧请求不得回写。
      if (!ideaInput.current || ideaInput.current.matches(":disabled")) return;
      report(t("your idea"), onApply(assistSuggestion(result)), result.failedStages.length > 0);
    } catch (cause) {
      setFailure({ message: "AI could not draft this right now. Nothing here changed; try again or fill it in yourself.", cause });
    } finally {
      setPending(false);
    }
  }

  function pickTemplate(id: string) {
    const template = templates?.find((item) => item.id === id);
    if (!template) return;
    setFailure(null);
    report(template.name, onApply(templateSuggestion(template)));
  }

  return (
    <div className="mb-5 border-b border-[var(--ad-border)] pb-4" data-testid="character-create-prefill">
      <div className="grid items-end gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="min-w-0">
          <label className="block text-xs font-semibold" htmlFor="character-create-idea">
            {t("Start from one line (optional)")}
          </label>
          <div className="mt-1 flex gap-2">
            <input
              aria-describedby="character-create-idea-hint"
              className={fieldClass}
              id="character-create-idea"
              maxLength={400}
              onChange={(event) => setSeed(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) void generate();
              }}
              placeholder={t("A witty night nurse")}
              readOnly={pending}
              ref={ideaInput}
              value={seed}
            />
            <WorkspaceButton className="shrink-0 whitespace-nowrap" disabled={pending || seed.trim().length < 3} onClick={() => void generate()}>
              {pending ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : <Sparkles aria-hidden="true" className="h-4 w-4" />}
              {t(pending ? "Drafting…" : "Fill with AI")}
            </WorkspaceButton>
          </div>
        </div>
        {templatesError ? (
          <button
            className="min-h-11 text-left text-sm font-medium underline underline-offset-4"
            onClick={() => { setTemplatesError(false); setTemplateRetry((value) => value + 1); }}
            type="button"
          >
            {t("Retry loading templates")}
          </button>
        ) : (
          <label className="min-w-0 text-xs font-semibold">
            {t("Or start from a template (optional)")}
            <select
              className={`${fieldClass} mt-1 font-normal`}
              defaultValue=""
              disabled={pending || !templates?.length}
              onChange={(event) => {
                pickTemplate(event.target.value);
                event.target.value = "";
              }}
            >
              <option value="">{t(!templates ? "Loading templates…" : templates.length ? "Choose a template" : "No templates available")}</option>
              {templates?.map((template) => <option key={template.id} value={template.id}>{template.name}</option>)}
            </select>
          </label>
        )}
      </div>
      <p className="mt-2 text-xs leading-5 text-[var(--ad-text-muted)]" id="character-create-idea-hint">
        {t("AI fills empty fields only. Enter at least 3 characters.")}
      </p>
      {failure ? (
        <div className="mt-3 rounded-md bg-[var(--ad-red-bg)] p-2 text-sm text-[var(--ad-red-text)]" role="alert">
          <p>{t(failure.message)}</p>
          {failure.cause ? <RequestErrorDetails technical={operatorErrorCopy(failure.cause).technical} /> : null}
        </div>
      ) : null}
      {notice ? (
        <div className="mt-3 rounded-md bg-[var(--ad-green-bg)] p-2 text-sm text-[var(--ad-green-text)]" role="status">
          <p>
            {notice.filled.length > 0
              ? t("Filled from {source}: {fields}.", { source: notice.source, fields: notice.filled.map((field) => t(field)).join(" · ") })
              : t("{source} had nothing new for the empty fields.", { source: notice.source })}
          </p>
          {notice.kept.length > 0 ? <p className="mt-1">{t("Kept what you already wrote: {fields}.", { fields: notice.kept.map((field) => t(field)).join(" · ") })}</p> : null}
          {notice.partial ? <p className="mt-1">{t("AI could not draft every field. Fill in the rest or try again.")}</p> : null}
        </div>
      ) : null}
    </div>
  );
}

type TagOption = { id: string; label: string; isSensitive?: boolean };

export function CharacterCreateTagPicker({
  selected,
  onChange,
}: {
  selected: readonly string[];
  onChange: (next: string[]) => void;
}) {
  const { t } = useAdminI18n();
  const [tags, setTags] = useState<TagOption[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    void apiGet<{ items: TagOption[] }>("/api/v2/admin/content/tags")
      .then((data) => { if (current) setTags(data.items); })
      .catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, []);
  // Tags are optional: an unavailable vocabulary must never stand in the way of creating.
  if (!selected.length && (failed || tags?.length === 0)) return null;
  const unknownTags = selected.filter((id) => failed || (tags && !tags.some((tag) => tag.id === id)));
  return (
    <details className="border-t border-[var(--ad-border)] pt-2" data-testid="character-create-tags">
      <summary className="cursor-pointer text-sm font-semibold leading-10">
        {t("Tags (optional)")}
        {selected.length ? ` · ${selected.length}/${MAX_CHARACTER_TAGS}` : ""}
        {unknownTags.length ? <span className="ml-2 text-[var(--ad-yellow-text)]">{t("Check restored tags")}</span> : null}
      </summary>
      {unknownTags.length ? (
        <button className="min-h-10 text-sm underline underline-offset-4" onClick={() => onChange(selected.filter((id) => !unknownTags.includes(id)))} type="button">
          {t("Remove unverified tags ({count})", { count: unknownTags.length })}
        </button>
      ) : null}
      {failed ? null : !tags ? <p className="mt-2 text-xs text-[var(--ad-text-muted)]">{t("Loading tags")}</p> : (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {tags.map((tag) => {
            const active = selected.includes(tag.id);
            return (
              <button
                aria-pressed={active}
                className={`min-h-9 break-words rounded-md border px-3 text-xs font-medium disabled:opacity-50 ${active ? "border-[var(--ad-ink)] bg-[var(--ad-ink)] text-white" : "border-[var(--ad-border)] text-[var(--ad-text-muted)]"}`}
                disabled={!active && selected.length >= MAX_CHARACTER_TAGS}
                key={tag.id}
                onClick={() => onChange(active ? selected.filter((id) => id !== tag.id) : [...selected, tag.id])}
                type="button"
              >
                {tag.label}{tag.isSensitive ? ` · ${t("Sensitive")}` : ""}
              </button>
            );
          })}
        </div>
      )}
    </details>
  );
}
