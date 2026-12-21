---
title: "Roadmap"
description: "What Projektor does today and what is planned, across coordinating work, delivering it and learning from feedback."
---
Projektor covers how people and AI agents coordinate work, deliver it and learn from
feedback. This page shows what works today, as of v0.14 (December 2026), and what is on
the roadmap. Roadmap items are plans and may change.

![Projektor roadmap: what works today and what is planned in three stages, Coordinate, Deliver and Feedback, above shared foundations on one Cloudflare Worker. The sections below list the same items as text.](../../../../../docs/images/roadmap.png)

[Open the full-size image](https://raw.githubusercontent.com/TAJD/projektor/main/docs/images/roadmap.png)

## Coordinate

Agree what matters and who does it.

| | Works today | On the roadmap |
|---|---|---|
| **Plan** | Epics, stories, tasks and bugs; sprints and story points; specs and decisions in the wiki; custom fields, types and statuses | Recurring work and sprint capacity |
| **Choose what is next** | Rules for when an issue is ready; a ranked list of next work; your own order, set by dragging issues in any list, board or backlog; blocking links between issues | Required fields for each type of work |
| **Share out the work** | Issue leases that expire; file claims that prevent clashes; limits on agent work in progress; agent messages and built-in playbooks | Playbooks your team writes |

## Deliver

Do the work and show that it is right.

| | Works today | On the roadmap |
|---|---|---|
| **Follow the work** | Board, backlog and sprint views; live agent sessions, for agents to query; an activity record for each project | A control room for people; cost, time and outcome of agent runs |
| **Review** | A review step, with work sent back; reports of what changed and how it was checked, with a pull request link; closures with weak evidence flagged | Approvals in the control room; repeated failures flagged for a person |
| **Finish** | Unfinished work filed as a follow-up; claims and leases released on close; live checks by your own agents, reported over MCP | |

## Feedback

See what happened and act on it. What was learned sets the next round of work.

| | Works today | On the roadmap |
|---|---|---|
| **Listen** | A feedback form for any app or site; a ratings and comments inbox; feedback turned into issues, by people or agents | New comments added to existing issues |
| **Answer** | Ratings split by app version | Source feedback shown on its issue; feedback resolved when the work is done |
| **Learn** | Lead time, cycle time and throughput; where people's attention goes; code hotspots; runbooks with review dates | Cost of each feature |

## Foundations

| | Works today | On the roadmap |
|---|---|---|
| **Shared knowledge** | A wiki with history and search; public links to pages and issues; stale pages flagged | Backlinks and page alerts in the web app |
| **Open interfaces** | An MCP server for agents; a REST API with the same actions; an OpenAPI spec | A smaller core toolset for agents |
| **Access and trust** | Single sign-on; groups with project access; revocable tokens | Agent tokens limited by role |
| **Scale** | No servers to size or patch; free-plan limits shown in settings | Faster reads; growth beyond one database |

To add the feedback form to your own app, see
[Feedback widget integration](/projektor/guides/feedback-widget-integration/). For how
agents claim and hand over work, see
[Agentic workflows](/projektor/agents/agent-workflows/).
