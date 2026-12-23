import { defineSeed } from 'void/seed';
import { sqliteAsD1 } from '../scripts/lib/sqlite-d1.ts';
import type { SqliteHandle } from '../scripts/lib/sqlite-d1.ts';
import { hashPassword, randomHex } from '../server/auth.ts';
import { initProjectDefaults, recordActivity } from '../server/db.ts';
import type { IssueTypeRow, StatusRow } from '../server/types.ts';

function addDays(offset: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return d.toISOString().slice(0, 10);
}

export async function seedDemoDataIfEmpty(env: { DB: D1Database }): Promise<boolean> {
  const existing = await env.DB.prepare('SELECT COUNT(*) as c FROM users').first<{ c: number }>();
  if ((existing?.c || 0) > 0) return false;

  const pwHash = await hashPassword('tasklog123');
  const demoUsers = [
    { user_id: 'admin', email: 'admin@tasklog.example', name: 'Alex Yamada', role: 'admin', color: '#4263EB' },
    { user_id: 'sato', email: 'sato@tasklog.example', name: 'Misaki Sato', role: 'member', color: '#1C7ED6' },
    { user_id: 'suzuki', email: 'suzuki@tasklog.example', name: 'Kenta Suzuki', role: 'member', color: '#E8590C' },
    { user_id: 'tanaka', email: 'tanaka@tasklog.example', name: 'Ayaka Tanaka', role: 'member', color: '#D6336C' },
  ];

  const userIds: number[] = [];
  for (const u of demoUsers) {
    const res = await env.DB.prepare(
      'INSERT INTO users (user_id, email, name, password_hash, role, avatar_color) VALUES (?, ?, ?, ?, ?, ?)'
    )
      .bind(u.user_id, u.email, u.name, pwHash, u.role, u.color)
      .run();
    userIds.push(res.meta.last_row_id);
    await env.DB.prepare("INSERT INTO api_keys (user_id, api_key, memo) VALUES (?, ?, 'Demo API key')")
      .bind(res.meta.last_row_id, `pk_${randomHex(20)}`)
      .run();
  }
  const [adminId, satoId, suzukiId, tanakaId] = userIds;

  await env.DB.prepare("UPDATE space_settings SET space_name = 'Tasklog Demo Space' WHERE id = 1").run();

  const p1 = await env.DB.prepare(
    "INSERT INTO projects (project_key, name, description, icon_color, theme, created_by) VALUES ('TASK', 'Tasklog Core', 'Open-source project management tool running on Cloudflare Workers + D1 + R2', '#4655C4', 'indigo', ?)"
  )
    .bind(adminId)
    .run();
  const packId = p1.meta.last_row_id;
  await initProjectDefaults(env.DB, packId, adminId, 'Tasklog Core');
  for (const uid of [satoId, suzukiId, tanakaId]) {
    await env.DB.prepare("INSERT OR IGNORE INTO project_members (project_id, user_id, role, pinned) VALUES (?, ?, 'member', 1)")
      .bind(packId, uid)
      .run();
  }
  await env.DB.prepare('UPDATE project_members SET pinned = 1 WHERE project_id = ? AND user_id = ?').bind(packId, adminId).run();

  const p2 = await env.DB.prepare(
    "INSERT INTO projects (project_key, name, description, icon_color, theme, created_by) VALUES ('WEB', 'Corporate Website Refresh', 'Brand renewal and landing page creation', '#c97279', 'rose', ?)"
  )
    .bind(adminId)
    .run();
  const webId = p2.meta.last_row_id;
  await initProjectDefaults(env.DB, webId, adminId, 'Corporate Website Refresh');
  for (const uid of [satoId, tanakaId]) {
    await env.DB.prepare("INSERT OR IGNORE INTO project_members (project_id, user_id, role, pinned) VALUES (?, ?, 'member', 0)")
      .bind(webId, uid)
      .run();
  }

  const p3 = await env.DB.prepare(
    "INSERT INTO projects (project_key, name, description, icon_color, theme, created_by) VALUES ('MKT', 'OSS Release Campaign', 'Launch preparation and documentation updates', '#393939', 'charcoal', ?)"
  )
    .bind(adminId)
    .run();
  const mktId = p3.meta.last_row_id;
  await initProjectDefaults(env.DB, mktId, adminId, 'OSS Release Campaign');

  async function getMeta(projectId: number): Promise<{ typeByName: Record<string, number>; statusByName: Record<string, number> }> {
    const types = (
      await env.DB.prepare('SELECT * FROM issue_types WHERE project_id = ? ORDER BY display_order').bind(projectId).all<IssueTypeRow>()
    ).results;
    const statuses = (
      await env.DB.prepare('SELECT * FROM statuses WHERE project_id = ? ORDER BY display_order').bind(projectId).all<StatusRow>()
    ).results;
    return {
      typeByName: Object.fromEntries(types.map((t) => [t.name, t.id])),
      statusByName: Object.fromEntries(statuses.map((s) => [s.name, s.id])),
    };
  }

  const catFe = (await env.DB.prepare("INSERT INTO categories (project_id, name) VALUES (?, 'Frontend')").bind(packId).run()).meta
    .last_row_id;
  const catBe = (await env.DB.prepare("INSERT INTO categories (project_id, name) VALUES (?, 'Workers API')").bind(packId).run()).meta
    .last_row_id;
  const catInfra = (await env.DB.prepare("INSERT INTO categories (project_id, name) VALUES (?, 'Cloudflare Infra')").bind(packId).run())
    .meta.last_row_id;

  const ms1 = (
    await env.DB.prepare("INSERT INTO milestones (project_id, name, start_date, release_due_date) VALUES (?, 'v1.0 MVP Release', ?, ?)")
      .bind(packId, addDays(-10), addDays(14))
      .run()
  ).meta.last_row_id;
  const ms2 = (
    await env.DB.prepare("INSERT INTO milestones (project_id, name, start_date, release_due_date) VALUES (?, 'v1.1 GitHub Integration', ?, ?)")
      .bind(packId, addDays(15), addDays(35))
      .run()
  ).meta.last_row_id;

  const packMeta = await getMeta(packId);
  const packIssues = [
    {
      type: 'Task',
      status: 'Closed',
      priority: 2,
      assignee: adminId,
      cat: catInfra,
      ms: ms1,
      start: addDays(-9),
      due: addDays(-4),
      est: 6,
      act: 5.5,
      summary: 'Design Cloudflare D1 schema and migrations',
      desc: 'Design the D1 schema covering projects, issues, Wiki, files, and GitHub integration.',
    },
    {
      type: 'Task',
      status: 'Resolved',
      priority: 2,
      assignee: satoId,
      cat: catFe,
      ms: ms1,
      start: addDays(-6),
      due: addDays(-1),
      est: 12,
      act: 10,
      summary: 'Implement sidebar and issue list UI',
      desc: 'Build the global bar, sidebar, issue list table, and right slide-over panel.',
    },
    {
      type: 'Task',
      status: 'In Progress',
      priority: 2,
      assignee: adminId,
      cat: catFe,
      ms: ms1,
      start: addDays(-3),
      due: addDays(4),
      est: 16,
      act: 8,
      summary: 'Implement Gantt chart (project and cross-project views)',
      desc: 'Support dragging bars to reschedule, day/week/month zoom levels, assignee grouping, and detail side panel.',
    },
    {
      type: 'Bug',
      status: 'Open',
      priority: 2,
      assignee: adminId,
      cat: catBe,
      ms: ms1,
      start: addDays(-4),
      due: addDays(-1),
      est: 3,
      act: null,
      summary: 'Bulk update cannot clear milestone back to unset',
      desc: 'Fix handling when selecting an empty value in the bulk edit modal.',
    },
    {
      type: 'Request',
      status: 'In Progress',
      priority: 3,
      assignee: suzukiId,
      cat: catBe,
      ms: ms1,
      start: addDays(-2),
      due: addDays(5),
      est: 10,
      act: 4,
      summary: 'GitHub repository integration and webhook auto-close',
      desc: 'Allow browsing GitHub files, commits, branches, and PRs from the Git tab.',
    },
    {
      type: 'Task',
      status: 'Open',
      priority: 3,
      assignee: tanakaId,
      cat: catFe,
      ms: ms1,
      start: addDays(1),
      due: addDays(7),
      est: 8,
      act: null,
      summary: 'Project data import and export',
      desc: 'Support exporting/importing project data as JSON and importing issues from CSV files.',
    },
    {
      type: 'Request',
      status: 'Open',
      priority: 4,
      assignee: satoId,
      cat: catFe,
      ms: ms2,
      start: addDays(10),
      due: addDays(20),
      est: 6,
      act: null,
      summary: 'Per-project theme color switching (10-color palette)',
      desc: 'Allow changing the sidebar theme color from the project theme settings screen.',
    },
  ];

  let seq = 0;
  const createdPackIssues: { id: number; key: string; summary: string }[] = [];
  for (const it of packIssues) {
    seq++;
    const key = `TASK-${seq}`;
    const r = await env.DB.prepare(
      `INSERT INTO issues (project_id, key_id, issue_key, issue_type_id, summary, description, status_id, priority_id, assignee_id, category_id, milestone_id, start_date, due_date, estimated_hours, actual_hours, created_by, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        packId,
        seq,
        key,
        packMeta.typeByName[it.type],
        it.summary,
        it.desc,
        packMeta.statusByName[it.status],
        it.priority,
        it.assignee,
        it.cat,
        it.ms,
        it.start,
        it.due,
        it.est,
        it.act,
        adminId,
        it.assignee
      )
      .run();
    const issueId = r.meta.last_row_id;
    createdPackIssues.push({ id: issueId, key, summary: it.summary });
    await recordActivity(env.DB, {
      projectId: packId,
      type: 1,
      issueId,
      content: { issue_key: key, summary: it.summary },
      userId: it.assignee,
    });
  }

  seq++;
  const subKey = `TASK-${seq}`;
  await env.DB.prepare(
    `INSERT INTO issues (project_id, key_id, issue_key, parent_issue_id, issue_type_id, summary, description, status_id, priority_id, assignee_id, category_id, milestone_id, start_date, due_date, created_by, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      packId,
      seq,
      subKey,
      createdPackIssues[2].id,
      packMeta.typeByName['Task'],
      'Support collapsing the Gantt chart left pane',
      'Allow toggling visibility of the left table pane.',
      packMeta.statusByName['In Progress'],
      3,
      satoId,
      catFe,
      ms1,
      addDays(0),
      addDays(3),
      adminId,
      satoId
    )
    .run();

  await env.DB.prepare('UPDATE projects SET issue_seq = ? WHERE id = ?').bind(seq, packId).run();

  await env.DB.prepare('INSERT INTO issue_comments (issue_id, content, change_log_json, created_by) VALUES (?, ?, ?, ?)')
    .bind(
      createdPackIssues[2].id,
      '@sato The side panel UI looks great! Drag-and-drop rescheduling worked as well.',
      JSON.stringify([{ field: 'status_id', label: 'Status', old: 'Open', new: 'In Progress' }]),
      adminId
    )
    .run();
  await env.DB.prepare("INSERT INTO stars (target_type, target_id, user_id) VALUES ('issue', ?, ?)")
    .bind(createdPackIssues[2].id, satoId)
    .run();

  const ghRepo = await env.DB.prepare(
    "INSERT INTO github_repos (project_id, owner, repo, display_name, default_branch, auto_close_issues, space_credentials) VALUES (?, 'tasklog-demo', 'tasklog', 'tasklog-demo/tasklog', 'main', 1, 1)"
  )
    .bind(packId)
    .run();
  await env.DB.prepare(
    `INSERT INTO github_events (project_id, repo_id, event_type, ref_number, title, body, author, url, sha, state, linked_issue_keys_json)
     VALUES (?, ?, 'pull_request', 12, 'feat: D&D support for Gantt chart and board (TASK-3)', 'Added the Gantt chart implementation for TASK-3.', 'sato', '', 'a8f3d21', 'open', '["TASK-3"]')`
  )
    .bind(packId, ghRepo.meta.last_row_id)
    .run();
  await env.DB.prepare(
    `INSERT INTO github_events (project_id, repo_id, event_type, title, body, author, url, sha, state, linked_issue_keys_json)
     VALUES (?, ?, 'push', 'feat(db): D1 initial migration schema (fixes TASK-1)', 'fixes TASK-1', 'admin', '', 'c91e04b', 'pushed', '["TASK-1"]')`
  )
    .bind(packId, ghRepo.meta.last_row_id)
    .run();

  const webMeta = await getMeta(webId);
  const webIssues = [
    {
      type: 'Task',
      status: 'In Progress',
      priority: 2,
      assignee: satoId,
      start: addDays(-4),
      due: addDays(6),
      summary: 'Create new homepage design mockup',
    },
    {
      type: 'Task',
      status: 'Open',
      priority: 3,
      assignee: tanakaId,
      start: addDays(2),
      due: addDays(10),
      summary: 'Interview and draft customer case study page',
    },
    {
      type: 'Bug',
      status: 'Closed',
      priority: 2,
      assignee: adminId,
      start: addDays(-7),
      due: addDays(-2),
      summary: 'Fix broken global navigation layout on mobile',
    },
  ];
  let wSeq = 0;
  for (const wi of webIssues) {
    wSeq++;
    const key = `WEB-${wSeq}`;
    const r = await env.DB.prepare(
      `INSERT INTO issues (project_id, key_id, issue_key, issue_type_id, summary, description, status_id, priority_id, assignee_id, start_date, due_date, created_by, updated_by)
       VALUES (?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        webId,
        wSeq,
        key,
        webMeta.typeByName[wi.type],
        wi.summary,
        webMeta.statusByName[wi.status],
        wi.priority,
        wi.assignee,
        wi.start,
        wi.due,
        adminId,
        wi.assignee
      )
      .run();
    await recordActivity(env.DB, {
      projectId: webId,
      type: 1,
      issueId: r.meta.last_row_id,
      content: { issue_key: key, summary: wi.summary },
      userId: wi.assignee,
    });
  }
  await env.DB.prepare('UPDATE projects SET issue_seq = ? WHERE id = ?').bind(wSeq, webId).run();

  const wikiPages = [
    {
      name: 'Cloudflare Deployment Guide',
      tags: ['Infra', 'Cloudflare'],
      content:
        '# Cloudflare Workers Deployment Guide\n\nRuns on the $5/month Workers Paid plan.\n\n```bash\nnpx wrangler d1 create tasklog-db\nnpx wrangler r2 bucket create tasklog-storage\nnpm run db:migrate:remote\nnpm run deploy\n```\n',
    },
    {
      name: 'Import and Export Data',
      tags: ['Operations', 'Guide'],
      content:
        '# Import and Export Data\n\nYou can use the following options from Project Settings > Import & Export:\n\n1. **Project JSON export/import (tasklog-export-v1)**\n2. **Issue CSV import (UTF-8 / Shift_JIS supported)**\n3. **Bulk operations via REST API / tasklog CLI**\n',
    },
  ];
  for (const wp of wikiPages) {
    const wr = await env.DB.prepare(
      'INSERT INTO wikis (project_id, name, content, tags_json, version, created_by, updated_by) VALUES (?, ?, ?, ?, 1, ?, ?)'
    )
      .bind(packId, wp.name, wp.content, JSON.stringify(wp.tags), adminId, adminId)
      .run();
    await env.DB.prepare('INSERT INTO wiki_revisions (wiki_id, version, name, content, updated_by) VALUES (?, 1, ?, ?, ?)')
      .bind(wr.meta.last_row_id, wp.name, wp.content, adminId)
      .run();
  }

  return true;
}

// `void db seed` hands over the local D1 database as a Drizzle client over better-sqlite3.
export default defineSeed(async (ctx) => {
  if (ctx.dialect !== 'sqlite') throw new Error(`Tasklog seeds a D1 (sqlite) database, got ${ctx.dialect}`);
  // Drizzle keeps the driver handle on `$client`; its type is not part of the seed context.
  const { $client } = ctx.db as unknown as { $client: SqliteHandle };
  const seeded = await seedDemoDataIfEmpty({ DB: sqliteAsD1($client) });
  console.log(seeded ? 'Seeded Tasklog demo data.' : 'Database already contains data.');
});
