import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import type {
  EnvironmentId,
  PullRequestDetailView,
  PullRequestRef,
  PullRequestReviewVerdict,
} from "@t3tools/contracts";
import { ChevronDownIcon, MessageSquareIcon, Trash2Icon, XIcon } from "lucide-react";
import { msg, T, useGT, useMessages, plural, part, select } from "gt-react";
import { useRef, useState } from "react";

import {
  Menu,
  MenuItem,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuTrigger,
  MenuSeparator,
} from "../ui/menu";
import { Button } from "../ui/button";
import { OpenPopupRegistration } from "../ui/open-popups";
import { Popover, PopoverClose, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { PullRequestCommentForm } from "./PullRequestCommentForm";
import { PullRequestReviewForm, VERDICTS } from "./PullRequestReviewForm";
import {
  pullRequestReviewKey,
  usePendingReviewComments,
  usePullRequestReviewStore,
} from "./pullRequestReviewStore";
import { pullRequestCompletionScope } from "./PullRequestMarkdownTextarea";

import { changeRequestTermKind } from "./changeRequestTerm";

export type PullRequestComposerRequest =
  | { mode: "comment" }
  | { mode: "review"; verdict?: PullRequestReviewVerdict };

function allowedVerdicts(detail: PullRequestDetailView) {
  return detail.capabilities.review.verdicts.filter((verdict) =>
    detail.viewerPermissions.verdicts.includes(verdict),
  );
}

function useCommentLabel(detail: PullRequestDetailView) {
  const gt = useGT();
  const term = changeRequestTermKind(sourceControlClients.get(detail.provider).changeRequest);
  return gt`Comment on ${select(
    { term },
    {
      mr: "merge request",
      cr: "change request",
      other: "pull request",
    },
  )}`;
}

export function PullRequestReviewMenu({
  detail,
  onOpen,
}: {
  detail: PullRequestDetailView;
  onOpen: (request: PullRequestComposerRequest) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const commentLabel = useCommentLabel(detail);
  const canComment = detail.capabilities.comment && detail.viewerPermissions.comment;
  const verdicts = allowedVerdicts(detail);
  if (!canComment && verdicts.length === 0) return null;
  const label = verdicts.length > 0 ? gt({ context: "noun, composer mode" })`Review` : commentLabel;
  const trigger = (
    <Button
      size="xs"
      variant="outline"
      aria-label={label}
      onClick={verdicts.length === 0 ? () => onOpen({ mode: "comment" }) : undefined}
    >
      <MessageSquareIcon aria-hidden className="size-3.5" />
      <span className="@max-[34rem]/pr-header:hidden">{label}</span>
      {verdicts.length > 0 ? <ChevronDownIcon aria-hidden className="size-3" /> : null}
    </Button>
  );
  if (verdicts.length === 0) return trigger;
  return (
    <Menu>
      <MenuTrigger render={trigger} />
      <MenuPopup align="end">
        {canComment ? (
          <>
            <MenuItem onClick={() => onOpen({ mode: "comment" })}>
              <MessageSquareIcon />
              {commentLabel}
            </MenuItem>
            <MenuSeparator />
          </>
        ) : null}
        <MenuGroup>
          <MenuGroupLabel>{label}</MenuGroupLabel>
          {VERDICTS.filter(({ value }) => verdicts.includes(value)).map(
            ({ value, label, icon }) => (
              <MenuItem key={value} onClick={() => onOpen({ mode: "review", verdict: value })}>
                {icon}
                {value === "comment" ? resolve(msg("Review comment")) : resolve(label)}
              </MenuItem>
            ),
          )}
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}

export function PullRequestComposer({
  environmentId,
  reference,
  detail,
  shownHeadSha,
  actionPending,
  onCommentAction,
  onCommented,
  onReviewSubmitted,
  openReviewRequest,
}: {
  environmentId: EnvironmentId;
  reference: PullRequestRef;
  detail: PullRequestDetailView;
  /** The head the reader was shown, which a background refresh of `detail` can run ahead of. */
  shownHeadSha: string | undefined;
  actionPending: boolean;
  onCommentAction: (
    body: string,
    action: "close" | "reopen",
  ) => Promise<{ readonly commentPosted: boolean }>;
  onCommented: () => void;
  onReviewSubmitted: () => void;
  openReviewRequest?: PullRequestComposerRequest | undefined;
}) {
  const gt = useGT();
  const term = changeRequestTermKind(sourceControlClients.get(detail.provider).changeRequest);
  const [open, setOpen] = useState(false);
  const [reviewPending, setReviewPending] = useState(false);
  const [requestedVerdict, setRequestedVerdict] = useState<PullRequestReviewVerdict>("comment");
  const [requestedMode, setRequestedMode] = useState<"comment" | "review">("comment");
  const commentRef = useRef<HTMLTextAreaElement>(null);
  const reviewRef = useRef<HTMLTextAreaElement>(null);
  const pendingComments = usePendingReviewComments(reference);
  const clearComments = usePullRequestReviewStore((store) => store.clear);
  // Unsent summaries outlive the popover; select a boolean to avoid per-keystroke renders.
  const reviewKey = pullRequestReviewKey(reference);
  const summaryStarted = usePullRequestReviewStore(
    (store) => (store.summaries[reviewKey] ?? "").trim().length > 0,
  );
  const reviewStarted = pendingComments.length > 0 || summaryStarted;
  const [answeredOpenRequest, setAnsweredOpenRequest] = useState(openReviewRequest);
  if (openReviewRequest !== answeredOpenRequest) {
    setAnsweredOpenRequest(openReviewRequest);
    setRequestedMode(openReviewRequest?.mode ?? "review");
    if (openReviewRequest?.mode === "review" && openReviewRequest.verdict) {
      setRequestedVerdict(openReviewRequest.verdict);
    }
    setOpen(true);
  }

  const commentLabel = useCommentLabel(detail);
  const canComment = detail.capabilities.comment && detail.viewerPermissions.comment;
  const verdicts = allowedVerdicts(detail);
  if (!canComment && verdicts.length === 0) return null;

  const mode = canComment ? (verdicts.length === 0 ? "comment" : requestedMode) : "review";

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) setRequestedMode(reviewStarted ? "review" : "comment");
        setOpen(next);
      }}
    >
      {open ? <OpenPopupRegistration /> : null}
      <PopoverTrigger
        render={<Button size="icon" variant="glass" />}
        aria-label={
          pendingComments.length > 0
            ? gt`${plural(
                { count: pendingComments.length },
                {
                  one: part`Review ${select(
                    { term },
                    {
                      mr: "merge request",
                      cr: "change request",
                      other: "pull request",
                    },
                  )}, ${{ count: pendingComments.length }} comment pending`,
                  other: part`Review ${select(
                    { term },
                    {
                      mr: "merge request",
                      cr: "change request",
                      other: "pull request",
                    },
                  )}, ${{ count: pendingComments.length }} comments pending`,
                },
              )}`
            : reviewStarted || !canComment
              ? gt`Review ${select(
                  { term },
                  {
                    mr: "merge request",
                    cr: "change request",
                    other: "pull request",
                  },
                )}`
              : commentLabel
        }
      >
        <MessageSquareIcon className="size-4" />
        {pendingComments.length > 0 ? (
          <span
            aria-hidden
            className="absolute -top-1 -right-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-info px-1 text-3xs font-semibold tabular-nums text-white"
          >
            {pendingComments.length}
          </span>
        ) : null}
      </PopoverTrigger>
      <PopoverPopup
        keepMounted
        side="top"
        align="end"
        sideOffset={8}
        width="lg"
        initialFocus={mode === "review" ? reviewRef : commentRef}
        aria-label={gt`${select(
          { term },
          {
            mr: "Merge request",
            cr: "Change request",
            other: "Pull request",
          },
        )} composer`}
      >
        <div className="mb-3 flex items-center justify-between gap-2">
          {canComment && verdicts.length > 0 ? (
            <ToggleGroup
              aria-label={gt`Composer mode`}
              variant="segmented"
              value={[mode]}
              onValueChange={(next) => {
                const value = next[0];
                if (value === "comment" || value === "review") setRequestedMode(value);
              }}
            >
              <Toggle value="comment">
                <T context="noun, composer mode">Comment</T>
              </Toggle>
              <Toggle value="review">
                {pendingComments.length > 0
                  ? gt`Review (${{ count: pendingComments.length }})`
                  : gt({ context: "noun, composer mode" })`Review`}
              </Toggle>
            </ToggleGroup>
          ) : (
            <PopoverTitle>
              {mode === "review"
                ? gt`Review ${select(
                    { term },
                    {
                      mr: "merge request",
                      cr: "change request",
                      other: "pull request",
                    },
                  )}`
                : commentLabel}
            </PopoverTitle>
          )}
          <div className="flex items-center gap-1">
            {mode === "review" && pendingComments.length > 0 ? (
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Discard pending line comments`}
                title={gt`Discard pending line comments`}
                disabled={reviewPending}
                onClick={() => clearComments(reviewKey)}
              >
                <Trash2Icon className="size-3.5" />
              </Button>
            ) : null}
            <PopoverClose
              render={<Button size="icon-xs" variant="ghost" />}
              aria-label={gt`Close composer`}
            >
              <XIcon className="size-3.5" />
            </PopoverClose>
          </div>
        </div>
        {/* Keep forms mounted to preserve drafts and submit guards across dismissal. */}
        {verdicts.length > 0 ? (
          <div hidden={mode !== "review"}>
            <PullRequestReviewForm
              active={open && mode === "review"}
              environmentId={environmentId}
              reference={reference}
              headSha={shownHeadSha}
              completionScope={pullRequestCompletionScope(detail, environmentId, reference)}
              verdicts={verdicts}
              approvalAdvisory={detail.viewerPermissions.approvalAdvisory === true}
              requestedVerdict={requestedVerdict}
              onVerdictChange={setRequestedVerdict}
              requestChangesSummaryRequired={sourceControlClients
                .get(detail.provider)
                .reviewSummaryRequired("request-changes")}
              textareaRef={reviewRef}
              pending={reviewPending}
              onPendingChange={setReviewPending}
              onSubmitted={() => {
                setRequestedVerdict("comment");
                setOpen(false);
                onReviewSubmitted();
              }}
              // A refusal usually means new commits, so show what the host has now.
              onRefused={onReviewSubmitted}
            />
          </div>
        ) : null}
        {canComment ? (
          <div hidden={mode !== "comment"}>
            <PullRequestCommentForm
              active={open && mode === "comment"}
              environmentId={environmentId}
              reference={reference}
              detail={detail}
              actionPending={actionPending}
              textareaRef={commentRef}
              onCommentAction={onCommentAction}
              onCommented={onCommented}
              onClose={() => setOpen(false)}
            />
          </div>
        ) : null}
      </PopoverPopup>
    </Popover>
  );
}
