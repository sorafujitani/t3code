import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  PullRequestComment,
  PullRequestDetailView,
  PullRequestRef,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { msg, T, useGT } from "gt-react";
import { ReplyIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { m } from "~/i18n/messages";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { useAtomCommand } from "~/state/use-atom-command";

import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { toastManager } from "../ui/toast";
import { visibleBody } from "./pullRequestDetail.logic";
import { PullRequestMarkdownEditor } from "./PullRequestMarkdownEditor";
import { pullRequestCompletionScope } from "./PullRequestMarkdownTextarea";

export type ReplyButtonFor = (comment: PullRequestComment, threadId?: string) => ReactNode;

interface ReplyTarget {
  scope: string;
  comment: PullRequestComment;
  threadId: string | undefined;
}

// The dialog belongs to the tab so virtualizing a timeline row cannot drop a draft.
export function usePullRequestReply({
  detail,
  environmentId,
  reference,
  threadRef,
  onRefresh,
}: {
  detail: PullRequestDetailView;
  environmentId: EnvironmentId;
  reference: PullRequestRef;
  threadRef: ScopedThreadRef | null;
  onRefresh: () => void;
}) {
  const gt = useGT();
  const [target, setTarget] = useState<ReplyTarget | null>(null);
  const [sending, setSending] = useState(false);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const scope = JSON.stringify([environmentId, reference.projectId, detail.url]);
  const canReply = useAtomValue(pullRequestEnvironment.replyToThread.permissionAtom(environmentId));
  const canComment = useAtomValue(pullRequestEnvironment.comment.permissionAtom(environmentId));
  const reply = useAtomCommand(pullRequestEnvironment.replyToThread, { reportFailure: false });
  const post = useAtomCommand(pullRequestEnvironment.comment, { reportFailure: false });

  const allowed = (comment: PullRequestComment, threadId?: string) =>
    detail.viewerPermissions.comment &&
    (threadId !== undefined
      ? canReply && detail.capabilities.review.reply
      : canComment &&
        detail.capabilities.comment &&
        detail.provider === "github" &&
        comment.kind !== "review-comment" &&
        visibleBody(comment.body) !== null);

  const replyButtonFor: ReplyButtonFor = (comment, threadId) =>
    allowed(comment, threadId) ? (
      <Button size="xs" variant="ghost" onClick={() => setTarget({ scope, comment, threadId })}>
        <ReplyIcon className="size-3.5" />
        <T context="verb, button">Reply</T>
      </Button>
    ) : null;

  if (target !== null && target.scope !== scope) setTarget(null);
  if (target?.scope !== scope || !allowed(target.comment, target.threadId)) {
    return { replyButtonFor, replyDialog: null };
  }

  const { comment, threadId } = target;
  // GitHub only threads review comments. For a PR-wide reply, make the quote editable.
  const quote =
    threadId === undefined
      ? comment.body
          .trim()
          .split(/\r\n?|\n/u)
          .map((line) => `> ${line}`)
          .join("\n") + "\n\n"
      : "";
  const send = async (text: string) => {
    const body = text.trim();
    if (sending || !body || body === quote.trim()) return;
    setSending(true);
    const result =
      threadId === undefined
        ? await post({ environmentId, input: { ...reference, body } })
        : await reply({ environmentId, input: { ...reference, threadId, body } });
    setSending(false);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: m(msg("Reply could not be posted")) });
      return;
    }
    setTarget((current) => (current === target ? null : current));
    onRefresh();
  };

  const replyDialog = (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !sending) setTarget(null);
      }}
    >
      <DialogPopup
        initialFocus={() => {
          const input = textarea.current;
          if (input) input.setSelectionRange(input.value.length, input.value.length);
          return input;
        }}
        showCloseButton={!sending}
      >
        <DialogHeader>
          <DialogTitle>
            {gt`Replying to ${{ titles: comment.author?.login ?? "ghost" }}`}
          </DialogTitle>
          {threadId !== undefined ? (
            <p className="line-clamp-3 whitespace-pre-wrap break-words text-xs text-muted-foreground">
              {comment.body}
            </p>
          ) : null}
        </DialogHeader>
        <DialogPanel>
          <PullRequestMarkdownEditor
            value={quote}
            textareaRef={textarea}
            cwd={detail.workspaceRoot}
            environmentId={environmentId}
            threadRef={threadRef}
            completionScope={pullRequestCompletionScope(detail, environmentId, reference)}
            label={gt`Reply to this conversation`}
            saving={sending}
            mode="reply"
            onCancel={() => setTarget(null)}
            onSave={(body) => void send(body)}
          />
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
  return { replyButtonFor, replyDialog };
}
