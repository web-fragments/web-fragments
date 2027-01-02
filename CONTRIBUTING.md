This project welcomes contributions and suggestions.

Join our community on [Discord](https://discord.gg/dcgA8YxyCb) in the **#development** channel to discuss ideas, ask questions, and collaborate with other contributors.

As a contributor, here are the guidelines we would like you to follow:

- [Code of Conduct](#code-of-conduct)
- [Found a Bug?](#found-a-bug)
- [Missing a Feature?](#missing-a-feature)
- [Submission Guidelines](#submission-guidelines)
  - [Submitting an Issue](#submitting-an-issue)
  - [Build the project from source](#build-the-project-from-source)
  - [Submitting a Pull Request (PR)](#submitting-a-pull-request-pr)
  - [Reviewing a Pull Request](#reviewing-a-pull-request)
    - [Pull request workflow](#pull-request-workflow)
    - [Addressing review feedback](#addressing-review-feedback)
      - [Updating the commit message](#updating-the-commit-message)
      - [Force pushes](#force-pushes)
    - [Merging a pull request](#merging-a-pull-request)
    - [After your pull request is merged](#after-your-pull-request-is-merged)
- [Coding Rules](#coding-rules)
- [Impact of a Change](#impact-of-a-change)
- [Commit Message Guidelines](#commit-message-guidelines)
  - [Commit Message Format](#commit-message-format)
    - [Commit Message Header](#commit-message-header)
      - [Type](#type)
      - [Scope](#scope)
      - [Summary](#summary)
    - [Commit Message Body](#commit-message-body)
    - [Commit Message Footer](#commit-message-footer)
  - [Revert commits](#revert-commits)

## Code of Conduct

We subscribe to the guidelines established by [Contributor's Covenant](https://www.contributor-covenant.org/) and their pledge. You can find the [Code of Conduct](./CODE_OF_CONDUCT.md)

## Found a Bug?

If you find a bug in the source code or a mistake or a typo in the documentation, you can help us by [submitting an issue][github-issues] to our [GitHub Repository][github]. Even better, you can [submit a Pull Request][github-pull-request] with a fix.

## Missing a Feature?

You can _request_ a new feature by [submitting an issue][github-issues] to our GitHub Repository.
If you would like to _implement_ a new feature, please consider the size of the change in order to determine the right steps to proceed:

- For a **Major Feature**, first open an issue and outline your proposal so that it can be discussed.
  This process allows us to better coordinate our efforts, prevent duplication of work, and help you to craft the change so that it is successfully accepted into the project.

  **Note**: Adding a new topic to the documentation, or significantly re-writing a topic, counts as a major feature.

- **Small Features** can be crafted and directly [submitted as a Pull Request][github-pull-request].

## Submission Guidelines

### Submitting an Issue

Before you submit an issue, please search the issue tracker. An issue for your problem might already exist and the discussion might inform you of workarounds readily available.

We want to fix all the issues as soon as possible, but before fixing a bug, we need to reproduce and confirm it.
In order to reproduce bugs, we require that you provide a minimal reproduction.
Having a minimal reproducible scenario gives us a wealth of important information without going back and forth to you with additional questions.

A minimal reproduction allows us to quickly confirm a bug (or point out a coding problem) as well as confirm that we are fixing the right problem.

We require a minimal reproduction to save maintainers' time and ultimately be able to fix more bugs.
Often, developers find coding problems themselves while preparing a minimal reproduction.
We understand that sometimes it might be hard to extract essential bits of code from a larger codebase but we really need to isolate the problem before we can fix it.

Unfortunately, we are not able to investigate / fix bugs without a minimal reproduction, so if we don't hear back from you, we are going to close an issue that doesn't have enough info to be reproduced.

You can file new issues by selecting from our [new issue templates][github-issues] and filling out the issue template.

### Build the project from source

If you are contributing bug fixes or new features to this project, you will need to clone the repository in your local machine and build the project from source, then run both unit tests and e2e tests before submitting your PR.

You may need to follow specific instructions per package or project.

You need pnpm 12 and a Node.js version that the `engines` field of the root [`package.json`](./package.json) allows, which today means a recent release of Node.js 22, 24 or 26; `pnpm install` stops with an engine error on other versions. See [AGENTS.md](./AGENTS.md#setup-and-commands) for why that range is narrower than "22 or newer", and for the setup and test commands.

Commits that only change formatting are listed in [`.git-blame-ignore-revs`](./.git-blame-ignore-revs). GitHub's blame view skips them, and so does your local `git blame` once you run this in your clone:

```shell
git config blame.ignoreRevsFile .git-blame-ignore-revs
```

### Submitting a Pull Request (PR)

Before you submit your Pull Request (PR) consider the following guidelines:

1. Search [GitHub][github-pull-request] for an open or closed PR that relates to your submission.
   You don't want to duplicate existing efforts.

2. Be sure that an issue describes the problem you're fixing, or documents the design for the feature you'd like to add.
   Discussing the design upfront helps to ensure that we're ready to accept your work.

3. [Fork](https://docs.github.com/en/github/getting-started-with-github/fork-a-repo) repo.

4. In your forked repository, make your changes in a new git branch:

```shell
git checkout -b my-fix-branch main
```

6. Create your patch, **including appropriate test cases**.

7. Follow our [Coding Rules](#coding-rules).

8. Commit your changes using a descriptive commit message that follows our [commit message conventions](#commit-message-guidelines). Adherence to these conventions is necessary because release notes are automatically generated from these messages.

```shell
git commit --all
```

Note: the optional commit `-a` command line option will automatically "add" and "rm" edited files.

9. Push your branch to GitHub:

```shell
git push origin my-fix-branch
```

10. In GitHub, send a pull request to `web-fragments:main`, and open it as a **draft**. While it's a draft, you can amend, rebase and force push freely.

11. When CI passes and the commits are in the shape you'd like to merge, mark the pull request as **ready for review**. From then on, follow the [pull request workflow](#pull-request-workflow).

### Reviewing a Pull Request

The development team reserves the right not to accept pull requests from community members who haven't been good citizens of the community. Such behavior includes not following the [our code of conduct](#code-of-conduct).

#### Pull request workflow

A pull request goes through these stages. A repo committer is a maintainer with write access to this repository.

| Stage            | What happens                                                                       | Force push?                              |
| ---------------- | ---------------------------------------------------------------------------------- | ---------------------------------------- |
| Draft            | Every pull request starts here. Shape the commits until they are ready for review. | Yes, freely                              |
| Ready for review | Feedback is addressed only with fixup commits, pushed on top of the existing ones. | No, with [two exceptions](#force-pushes) |
| Approved         | A repo committer squashes the fixup commits with a final interactive rebase.       | Yes, for the final rebase                |
| Merge queue      | The committer sends the pull request to the merge queue, which lands it on `main`. | No                                       |

This way reviewers can see exactly what changed since they last looked, several people can push small fixes to the same pull request without overwriting each other's work, and the history of `main` still contains only the final commits.

The "Version Packages" pull request is the one exception: the release automation generates it and updates it by force pushing.

#### Addressing review feedback

If we ask for changes via code reviews then:

1. Make the required updates to the code.

2. Re-run the test suites to ensure tests are still passing.

3. Commit the change as a fixup of the commit it belongs to, and push it without force:

```shell
git log --oneline upstream/main..   # find the commit that the change belongs to
git commit --all --fixup <commit>
git push
```

If the push is rejected because somebody else pushed to the branch in the meantime, run `git pull --rebase` and push again.

4. Reply to every review comment with a brief note on how you addressed it, or why you didn't, and resolve the conversation once it's settled. We don't merge a pull request while any review comment is unresolved.

That's it! Thank you for your contribution!

While the pull request has fixup commits, its `fixups` status is pending (yellow). You don't need to do anything about it: it only keeps the pull request from merging before a committer squashes the fixup commits.

##### Updating the commit message

A reviewer might often suggest changes to a commit message (for example, to add more context for a change or adhere to our [commit message guidelines](#commit-message-guidelines)). Propose the new message with a fixup commit too:

```shell
git commit --fixup=reword:<commit>
git push
```

This opens your editor with the current message. Keep the first line (`amend! ...`) as it is, because it tells git which commit to update, and edit the message below it. The result is an empty commit that holds the new message, and the final rebase applies it. To change the code and the message together, stage the code and use `--fixup=amend:<commit>` instead.

##### Force pushes

Once a pull request is ready for review, force push to its branch only in these two cases:

- The pull request's owner or a repo committer explicitly asks for it.
- The branch needs a rebase, for example because it conflicts with `main`. Update each conflicting commit individually, so that every commit is compatible with the new base. Don't resolve the conflicts in one extra commit, and don't squash the fixup commits yet:

```shell
git pull --rebase                    # first, get everybody's commits
git fetch upstream
git rebase --no-autosquash upstream/main
git push --force-with-lease
```

Always use `--force-with-lease`, never `--force`, and leave a comment on the pull request that says what you did.

#### Merging a pull request

Once a pull request has all the necessary approvals and every review comment is resolved, a repo committer squashes the fixup commits and sends the pull request to the merge queue. GitHub's merge queue can't squash fixup commits on its own, so this is a manual step:

```shell
gh pr checkout <number>
git fetch upstream
git rebase -i --autosquash --keep-base upstream/main
git diff @{1}                                        # prints nothing: only the history changed
git push --force-with-lease=<branch>:@{1}            # rejected if somebody pushed in the meantime
```

`--keep-base` squashes the commits without moving them to a newer `main`, so the approved code doesn't change. If the pull request also needs a rebase, do that first as a separate push, as described in [Force pushes](#force-pushes).

Check that the commit messages and the pull request's description describe the final state, wait for CI to pass, and add the pull request to the merge queue. Its [impact level](#impact-of-a-change) says which approvals are necessary.

To let committers do this on your fork, keep [Allow edits by maintainers](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/working-with-forks/allowing-changes-to-a-pull-request-branch-created-from-a-fork) enabled on your pull request. GitHub doesn't offer it for forks owned by an organization; in that case we'll ask you to do the final rebase.

#### After your pull request is merged

After your pull request is merged, you can safely delete your branch and pull the changes from the main (upstream) repository:

- Delete the remote branch on GitHub either through the GitHub web UI or your local shell as follows:

```shell
git push origin --delete my-fix-branch
```

- Check out the main branch:

```shell
git checkout main -f
```

- Delete the local branch:

```shell
git branch -D my-fix-branch
```

- Update your main with the latest upstream version:

```shell
git pull --ff upstream main
```

## Coding Rules

To ensure consistency throughout the source code, keep these rules in mind as you are working:

- All features or bug fixes **must be tested** by one or more specs (unit-tests).
- All public API methods **must be documented**.
- Checks **fail or stay silent**: a lint rule, test or other CI check is either an error or off, never a warning, because nobody reads warnings in CI. At runtime, throw an error for a mistake, and use warnings mainly for deprecations.
- Servers for development, samples and tests **listen on `127.0.0.1`**, and URLs use it, never `localhost`: `localhost` can be `127.0.0.1` or `::1`, and each has its own ports, so a server and its client could mean different addresses.
- New public API, changes to existing public API, and new or changed terms in the [glossary](https://web-fragments.dev/documentation/glossary) **must be signed off** by both Igor Minar (@IgorMinar) and Natalia Venditto (@anfibiacreativa). Public API is any observable behavior that users, apps, libraries and tools might reasonably depend on, not only exported functions and types. We keep the API surface as small and self-consistent as possible, and follow the design of native web APIs.

## Impact of a Change

Every pull request has an impact level. It says how much existing apps can notice, and what has to happen before the change lands. Rate what happens to an app that updates `web-fragments` and changes nothing else. If a pull request has several changes, the highest level counts. In doubt, pick the higher one.

| Level      | What existing apps notice                                                                                                                 | Examples                                                           | Needed before it lands                                               |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | -------------------------------------------------------------------- |
| **None**   | Nothing                                                                                                                                   | Tests, docs, CI, refactoring                                       | An approval                                                          |
| **Low**    | Production apps keep working without changes. Only error details, logs or local development differ, or a default that one option restores | Production mode as the default of the gateway                      | Sign-off from both maintainers                                       |
| **Medium** | Some apps must change their code or configuration, or get different headers, status codes or network behavior                             | A renamed option, another status code for a failed fragment        | Sign-off from both maintainers                                       |
| **High**   | Many apps can notice, or it's hard to find out why an app broke                                                                           | Script order, the timing of `load`, the DOM structure of fragments | A discussion in an issue or RFC, then sign-off from both maintainers |

New public API is at least medium, because we have to support it from then on.

The two maintainers are Igor Minar (@IgorMinar) and Natalia Venditto (@anfibiacreativa). They sign off a pull request by approving it. GitHub doesn't let them approve their own, so there they add the label `ready-for-queue` instead. With the approval of the other one, the sign-off is complete, and the pull request goes to the merge queue, whatever its level.

Only the maintainer who owns the pull request adds the label. An agent never adds it by itself, because it may use the maintainer's account, and nobody could tell the difference. If the public API or the behavior changes after a sign-off, remove the label and ask for a new approval.

A breaking change needs a changeset with migration steps, even if its impact is low.

## Commit Message Guidelines

We have very precise rules over how our git commit messages can be formatted. This leads to **more
readable messages** that are easy to follow when looking through the **project history**. But also,
we use the git commit messages to **generate the Contoso Real Estate project change log**.

### Commit Message Format

We have very precise rules over how our Git commit messages must be formatted.
This format leads to **easier to read commit history**.

CI checks the header of every commit in a pull request with [commitlint](https://commitlint.js.org). To check your commits before you push, run:

```shell
pnpm commitlint --from upstream/main
```

Each commit message consists of a **header**, a **body**, and a **footer**.

```
<header>
<BLANK LINE>
<body>
<BLANK LINE>
<footer>
```

The `header` is mandatory and must conform to the [Commit Message Header](#commit-message-header)

The `body` is mandatory for all commits except for those of type "docs".
When the body is present it must be at least 20 characters long and must conform to the [Commit Message Body](#commit-message-body) format.

The `footer` is optional. The [Commit Message Footer](#commit-message-footer) format describes what the footer is used for and the structure it must have.

#### Commit Message Header

```
<type>(<scope>): <short summary>
  │       │             │
  │       │             └─⫸ Summary in present tense. Not capitalized. No period at the end.
  │       │
  │       └─⫸ Commit Scope: |webfragments|reframed|gateway|elements|samples|docs|playground|ai
  │
  └─⫸ Commit Type: build|dev|style|ci|docs|feat|fix|perf|refactor|test
```

The `<type>` and `<summary>` fields are mandatory, the `(<scope>)` field is optional.

##### Type

Must be one of the following:

- `build`
- `ci`
- `style`
- `dev`
- `docs`
- `feat`
- `fix`
- `perf`
- `refactor`
- `test`

##### Scope

The scope should be the name of the npm package affected (as perceived by the person reading the changelog generated from commit messages).

The following is the list of supported scopes:

- client
- reframed
- gateway
- docs
- examples
- ai (instructions and setup for AI coding agents: `AGENTS.md`, `CLAUDE.md`, `.claude/`, `.claude-plugin/`, `ai-plugins/`)

##### Summary

Use the summary field to provide a succinct description of the change:

- use the imperative, present tense: "change" not "changed" nor "changes"
- don't capitalize the first letter
- no dot (.) at the end

#### Commit Message Body

Just as in the summary, use the imperative, present tense: "fix" **not "fixed" nor "fixes".**

Explain the motivation for the change in the commit message body. This commit message should explain _why_ you are making the change.
You can include a comparison of the previous behavior with the new behavior in order to illustrate the impact of the change.

#### Commit Message Footer

The footer can contain information about breaking changes and deprecations and is also the place to reference GitHub issues, ADO tickets, and other PRs that this commit closes or is related to.

For example:

```
BREAKING CHANGE: <breaking change summary>
<BLANK LINE>
<breaking change description + migration instructions>
<BLANK LINE>
<BLANK LINE>
Fixes #<issue number>
```

or

```
DEPRECATED: <what is deprecated>
<BLANK LINE>
<deprecation description + recommended update path>
<BLANK LINE>
<BLANK LINE>
Closes #<pr number>
```

Breaking Change section should start with the phrase "BREAKING CHANGE: " followed by a summary of the breaking change, a blank line, and a detailed description of the breaking change that also includes migration instructions.

Similarly, a Deprecation section should start with "DEPRECATED: " followed by a short description of what is deprecated, a blank line, and a detailed description of the deprecation that also mentions the recommended update path.

### Revert commits

If the commit reverts a previous commit, it should begin with `revert: `, followed by the header of the reverted commit.

The content of the commit message body should contain:

- information about the SHA of the commit being reverted in the following format: `This reverts commit <SHA>`,
- a clear description of the reason for reverting the commit message.

[coc]: https://github.com/web-fragments/web-fragments/blob/main/CODE_OF_CONDUCT.md
[github]: https://github.com/web-fragments/web-fragments
[github-issues]: https://github.com/web-fragments/web-fragments/issues/new/choose
[github-pull-request]: https://github.com/web-fragments/web-fragments/pulls
[dev-doc]: https://web-fragments.dev
