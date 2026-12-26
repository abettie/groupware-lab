# groupware-lab

ユーザーにしかできないこと以外をすべて AI（Claude Code）に任せて、グループウェアを開発する学習・検証用のプロジェクトです。

作るものは、予定・設備、コミュニケーション、情報共有・文書、勤怠の機能を備えたマルチテナント型の Web グループウェアです。詳しくは[要求定義](docs/requirements.md)を参照してください。

## 進め方

Plan、Issue 作成、実装、テスト、PR 作成、レビュー、レビュー反映、マージまでを AI が自律的に進めます。ユーザーは、判断が必要なときや情報が足りないときの確認に答え、ユーザーにしかできない操作を行います。

```mermaid
flowchart TD
    U["ユーザー"]
    L["司令塔（Opus）<br/>タスク分けの手配・進捗管理・作業記録"]
    T["タスク担当（Opus）<br/>設計・実装結果の確認・PR・マージ"]
    S["実装担当（Sonnet）<br/>実装・単体テスト"]

    L -->|確認事項| U
    U -->|回答| L
    L -->|タスクを割り当て| T
    T -->|結果を報告| L
    T -->|実装を依頼| S
    S -->|実装結果| T
```

1. 司令塔の依頼を受けたサブエージェントが、全体をタスクに分けてタスク一覧に書き出します。
2. 司令塔がタスク一覧を確認してコミットします。
3. 司令塔が各タスクをサブエージェントに割り当てます。
4. タスク担当が設計し、実装担当が実装します。タスク担当は結果を確認し、レビューを経てマージします。
5. 司令塔が進捗とタスク間の整合性を確認し、作業記録を残します。

司令塔は進捗管理に専念し、ほかの作業をサブエージェントに任せることで、コンテキストの増加を抑えます。

## 開発ルール

- 機能ごとに Issue を分け、1 つの Issue に 1 つの PR を対応させます。PR が大きくなりすぎないよう、Issue を適宜細かく分けます。
- 作業 branch は `master` から作り、PR も `master` に向けます。
- PR の本文に `Close #{Issue番号}` を入れ、マージ時に Issue を閉じます。
- マージコミットは作らず、squash merge で履歴を一直線に保ちます。
- Terraform の plan / apply は、ローカルの Floci に対しては AI が、AWS の dev / prod に対してはユーザーが実行します。

AI 向けの詳しいルールは [CLAUDE.md](CLAUDE.md) にあります。

## ドキュメント

| 文書 | 保存先 | 状態 |
|---|---|---|
| 要求定義 | [docs/requirements.md](docs/requirements.md) | 確定 |
| プロンプト履歴 | [docs/prompts.md](docs/prompts.md) | 自動で追記 |
| タスク一覧 | [docs/tasks.md](docs/tasks.md) | 随時更新 |
| 作業記録 | [docs/work-log.md](docs/work-log.md) | 随時更新 |
| 基本設計書 | [docs/design/basic-design.md](docs/design/basic-design.md) | 作成済み（構成、技術選定、DB の分離方式） |
| 基本設計: データモデル | [docs/design/data-model.md](docs/design/data-model.md) | 作成済み |
| 基本設計: 認証・認可 | [docs/design/auth-and-permissions.md](docs/design/auth-and-permissions.md) | 作成済み |
| 基本設計: API と処理の規則 | [docs/design/api-conventions.md](docs/design/api-conventions.md) | 作成済み |
| 基本設計: 画面と機能の一覧 | [docs/design/screens-and-features.md](docs/design/screens-and-features.md) | 作成済み |
| 詳細設計書 | [docs/design/detail/](docs/design/detail/) | 一部作成 |
| 結合テスト仕様書（Excel） | `docs/test/integration-test-spec.xlsx` | 未作成 |
