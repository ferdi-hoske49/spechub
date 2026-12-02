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

export function SpecRefinement({ disabled, busy, onSubmit }: { disabled?: boolean; busy?: boolean; onSubmit: (instruction: string) => Promise<boolean> }) {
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
        placeholder={`Describe what the agent should change, e.g. “${EXAMPLES[0]}”`}
        className="min-h-[88px] resize-y text-sm"
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={submit} disabled={disabled || busy || !value.trim()} size="sm">
          {busy ? <Loader2 className="animate-spin" /> : <Sparkles />}
          Update Specs
        </Button>
        <span className="text-[11px] text-muted-foreground">⌘/Ctrl + Enter · The agent receives the ticket, the current specs, the repository and your instruction.</span>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {EXAMPLES.slice(1).map((ex) => (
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
