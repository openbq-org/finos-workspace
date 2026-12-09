import Markdown from "markdown-to-jsx";
import { type ReactNode, useMemo } from "react";
import { CodeMarkdownOptions } from "~/components/AI/MarkdownOverrides";
import { ToolDescriptionMarkdown } from "~/components/AI/McpToolsDropdown";
import { cn } from "~/lib/utils";
import { sanitizeMarkdown } from "~/lib/utils/sanitize";

export const FeatureNote = ({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) => (
  <p className={cn("body-xs-regular text-ds-text-caption py-2", className)}>
    {children}
  </p>
);

export const FeatureItems = ({ children }: { children: ReactNode }) => (
  <div className="flex flex-col gap-2">{children}</div>
);

export const CardDescription = ({ content }: { content: string }) => (
  <>
    <hr className="border-surface-divider my-2.5 ml-6" />
    <div className="ml-6 [&_p:last-child]:mb-0">
      <ToolDescriptionMarkdown content={content} />
    </div>
  </>
);

export const textMatches = (term: string, ...fields: (string | null | undefined)[]) =>
  !term || fields.some((field) => field?.toLowerCase().includes(term));

export const SkillMarkdown = ({ content }: { content: string }) => {
  const sanitized = useMemo(() => sanitizeMarkdown(content), [content]);
  return (
    <div className="prose prose-xs max-w-none text-[11px] leading-4 dark:prose-invert [&_code]:text-[11px] [&_li]:text-[11px] [&_p]:text-[11px] [&_pre]:overflow-x-auto rounded p-3 max-h-96 overflow-y-auto border border-general-border-secondary bg-general-bg-primary">
      <Markdown options={CodeMarkdownOptions}>{sanitized}</Markdown>
    </div>
  );
};
