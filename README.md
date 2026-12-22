# Subthread for BB

[English](#english)

В меню треда выберите **New subthread**. Агент получит контекст беседы до последнего завершённого хода включительно. В новой ветке вы увидите только её собственные сообщения. Чтобы перечитать исходную переписку, откройте родительский тред на боковой панели.

Если хотите обсудить более раннюю идею, выберите **New subthread from here** в меню нужного ответа. В контекст попадёт весь ход агента, даже если в нём было несколько сообщений. Некоторые провайдеры позволяют ветвиться только с конца беседы.

Чтобы добавить существующий Side chat в дерево, выберите **Show side chat in tree** в меню исходного треда, затем нужный чат. Он появится в дереве со всей перепиской.

У веток общая рабочая папка и отдельные истории сообщений. При добавлении ветки в дерево BB 0.52.0 может один раз запустить агента в родительском треде и потратить часть квоты.

## Установка

Выполните команду на машине, где работает сервер BB. Плагины запускаются с правами сервера, поэтому перед подтверждением проверьте исходный код и версию.

```sh
bb plugin install https://github.com/svishniakov/bb-subthread
```

## English

Split a long conversation into topics you can reopen from the BB sidebar. Your agent keeps the context through the turn you choose. The new branch shows only its own messages. Open the parent thread to read the earlier conversation.

### Install

Run this command on the machine that runs your BB server. Review the source and version before confirming. BB plugins run with full trust.

```sh
bb plugin install https://github.com/svishniakov/bb-subthread
```

This follows the default branch. To check for updates, run `bb plugin outdated`. To install an available update, run `bb plugin update subthread`.

### Start a discussion

| What you want to do | Where to go |
| --- | --- |
| Continue from the latest completed turn | Open the thread menu and choose **New subthread**. |
| Explore an earlier idea | Open the menu on the assistant reply and choose **New subthread from here**. |
| Keep a side chat in the sidebar | Open the original thread menu and choose **Show side chat in tree**. Select the conversation you want to keep. |

For example, start with a release plan and open separate branches for pricing and onboarding. You can branch again inside either discussion. In the BB sidebar, expand the original thread to switch between them.

### What carries over

Subthread uses BB's native fork. The agent's context includes the entire turn you select, even if it contains several messages. Some providers can only fork from the latest turn.

BB reuses the source environment, so threads can read and change the same files. Forking a conversation does not create a separate Git worktree.

Moving a side chat into the tree keeps its messages and its link to the original thread. BB's normal rules for archiving and deleting related threads still apply.

When a branch joins the tree, BB 0.52.0 sends a system message to its parent. This can start a turn in the parent and use model quota. Subsequent replies in the branch stay separate.

## Development

Use the BB CLI with the SDK version pinned in `package.json`.

```sh
npm ci
npm run typecheck
npm test
bb plugin build
bb plugin publish --check --offline --source github
```

The last command checks the local Marketplace metadata. It does not publish a release.
