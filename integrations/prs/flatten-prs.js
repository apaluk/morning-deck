// One output item per active PR, with the fields the dashboard needs.
const out = [];
$input.all().forEach((item, i) => {
  const cfg = $('Config').itemMatching(i).json;
  for (const pr of item.json.value ?? []) {
    const author = pr.createdBy ?? {};
    out.push({
      json: {
        repoLabel: cfg.label,
        org: cfg.org,
        project: cfg.project,
        repo: cfg.repo,
        repoId: pr.repository?.id,
        projectId: pr.repository?.project?.id,
        prId: pr.pullRequestId,
        title: pr.title,
        url: `https://dev.azure.com/${cfg.org}/${encodeURIComponent(cfg.project)}/_git/${encodeURIComponent(cfg.repo)}/pullrequest/${pr.pullRequestId}`,
        author: author.displayName,
        isMine: (author.uniqueName ?? '').toLowerCase() === cfg.me,
        isDraft: !!pr.isDraft,
        hasConflicts: pr.mergeStatus === 'conflicts',
        createdAt: pr.creationDate,
        sourceBranch: (pr.sourceRefName ?? '').replace('refs/heads/', ''),
        targetBranch: (pr.targetRefName ?? '').replace('refs/heads/', ''),
        // vote: 10 approved, 5 approved w/ suggestions, 0 no vote, -5 waiting for author, -10 rejected
        reviewers: (pr.reviewers ?? [])
          .filter((r) => r.id !== author.id && !r.hasDeclined)
          .map((r) => ({
            name: r.displayName,
            vote: r.vote ?? 0,
            isRequired: !!r.isRequired,
            isGroup: !!r.isContainer,
            isMe: (r.uniqueName ?? '').toLowerCase() === cfg.me,
          })),
      },
      pairedItem: { item: i },
    });
  }
});
return out;
