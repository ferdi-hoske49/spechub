"use client";

import { useState } from "react";
import { Loader2, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

const EXAMPLES = [
  "API keys must expire after at most 90 days. Add the requirements, acceptance scenarios and implementation tasks.",
  "Split the tasks into smaller steps and add explicit test tasks for each group.",
  "Answer to open question: only admins may perform this action.",
];

export function SpecRefinement({
  disabled,
  busy,
  onSubmit,
  examples = EXAMPLES,
  submitLabel = "Update Specs",
  hint = "The agent receives the ticket, the current specs, the repository and your instruction.",
  icon: Icon = Sparkles,
}: {
  disabled?: boolean;
  busy?: boolean;
  onSubmit: (instruction: string) => Promise<boolean>;
  /** The first example is used as placeholder, the others as quick picks. */
  examples?: string[];
  submitLabel?: string;
  hint?: string;
  icon?: typeof Sparkles;
}) {
  const [value, setValue] = useState("");

  const submit = async () => {
    if (!value.trim()) return;
    const ok = await onSubmit(value.trim());
    if (ok) setValue("");
  };

  return (
    <div className="space-y-2">
      <Textarea
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void submit();
          }
        }}
        disabled={disabled || busy}
        placeholder={`Describe what the agent should change, e.g. “${examples[0]}”`}
        className="min-h-[88px] resize-y text-sm"
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={submit} disabled={disabled || busy || !value.trim()} size="sm">
          {busy ? <Loader2 className="animate-spin" /> : <Icon />}
          {submitLabel}
        </Button>
        <span className="text-[11px] text-muted-foreground">⌘/Ctrl + Enter · {hint}</span>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {examples.slice(1).map((ex) => (
          <button
            key={ex}
            type="button"
            disabled={disabled || busy}
            onClick={() => setValue(ex)}
            className="rounded-full border px-2.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
          >
            {ex.length > 70 ? ex.slice(0, 67) + "…" : ex}
          </button>
        ))}
      </div>
    </div>
  );
}
