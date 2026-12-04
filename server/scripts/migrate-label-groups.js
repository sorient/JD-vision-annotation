/**
 * 将旧「项目级 labels.project_id」迁移为「标签组 LabelGroup + labels.group_id」。
 * 幂等：已迁移则跳过。在 prisma db push 之前运行。
 */
require('dotenv').config({ path: require('path').resolve(__dirname, '../../.env') });
const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();

async function columnExists(table, column) {
  const rows = await prisma.$queryRawUnsafe(
    `SELECT COUNT(*) AS c FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    table,
    column
  );
  return Number(rows[0]?.c || 0) > 0;
}

async function tableExists(table) {
  const rows = await prisma.$queryRawUnsafe(
    `SELECT COUNT(*) AS c FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
    table
  );
  return Number(rows[0]?.c || 0) > 0;
}

async function main() {
  if (!(await tableExists('projects'))) {
    console.log('[migrate-label-groups] no projects table yet, skip');
    return;
  }

  // 确保 label_groups 存在
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS label_groups (
      id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(128) NOT NULL,
      description TEXT NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      UNIQUE KEY label_groups_name_key (name)
    )
  `);

  const hasProjectIdOnLabels =
    (await tableExists('labels')) && (await columnExists('labels', 'project_id'));
  const hasGroupIdOnLabels =
    (await tableExists('labels')) && (await columnExists('labels', 'group_id'));
  const hasLabelGroupOnProjects = await columnExists('projects', 'label_group_id');

  if (hasGroupIdOnLabels && hasLabelGroupOnProjects && !hasProjectIdOnLabels) {
    console.log('[migrate-label-groups] already migrated, skip');
    return;
  }

  if (hasProjectIdOnLabels) {
    console.log('[migrate-label-groups] migrating project-scoped labels → label groups...');

    if (!hasGroupIdOnLabels) {
      await prisma.$executeRawUnsafe(`ALTER TABLE labels ADD COLUMN group_id INT NULL`);
    }

    const projectIds = await prisma.$queryRawUnsafe(
      `SELECT DISTINCT project_id AS id FROM labels WHERE group_id IS NULL`
    );

    for (const row of projectIds) {
      const pid = Number(row.id);
      const proj = await prisma.$queryRawUnsafe(`SELECT id, name FROM projects WHERE id = ?`, pid);
      const pname = proj[0]?.name || `project-${pid}`;
      let gname = `迁移-${pname}`.slice(0, 120);
      // 唯一名
      const existing = await prisma.$queryRawUnsafe(
        `SELECT id FROM label_groups WHERE name = ?`,
        gname
      );
      let gid;
      if (existing[0]?.id) {
        gid = Number(existing[0].id);
      } else {
        await prisma.$executeRawUnsafe(
          `INSERT INTO label_groups (name, description, created_at, updated_at) VALUES (?, ?, NOW(3), NOW(3))`,
          gname,
          `由项目「${pname}」自动迁移`
        );
        const created = await prisma.$queryRawUnsafe(
          `SELECT id FROM label_groups WHERE name = ?`,
          gname
        );
        gid = Number(created[0].id);
      }
      await prisma.$executeRawUnsafe(
        `UPDATE labels SET group_id = ? WHERE project_id = ? AND group_id IS NULL`,
        gid,
        pid
      );
      if (!(await columnExists('projects', 'label_group_id'))) {
        await prisma.$executeRawUnsafe(
          `ALTER TABLE projects ADD COLUMN label_group_id INT NULL`
        );
      }
      await prisma.$executeRawUnsafe(
        `UPDATE projects SET label_group_id = ? WHERE id = ? AND (label_group_id IS NULL OR label_group_id = 0)`,
        gid,
        pid
      );
    }

    // 无标签的项目：建空组
    if (!(await columnExists('projects', 'label_group_id'))) {
      await prisma.$executeRawUnsafe(`ALTER TABLE projects ADD COLUMN label_group_id INT NULL`);
    }
    const orphans = await prisma.$queryRawUnsafe(
      `SELECT id, name FROM projects WHERE label_group_id IS NULL`
    );
    for (const p of orphans) {
      let gname = `迁移-${p.name}`.slice(0, 120);
      const existing = await prisma.$queryRawUnsafe(
        `SELECT id FROM label_groups WHERE name = ?`,
        gname
      );
      let gid;
      if (existing[0]?.id) {
        gid = Number(existing[0].id);
      } else {
        await prisma.$executeRawUnsafe(
          `INSERT INTO label_groups (name, description, created_at, updated_at) VALUES (?, ?, NOW(3), NOW(3))`,
          gname,
          `由项目「${p.name}」自动迁移（原无标签）`
        );
        const created = await prisma.$queryRawUnsafe(
          `SELECT id FROM label_groups WHERE name = ?`,
          gname
        );
        gid = Number(created[0].id);
      }
      await prisma.$executeRawUnsafe(`UPDATE projects SET label_group_id = ? WHERE id = ?`, gid, p.id);
    }

    // 卸掉旧 project_id
    try {
      await prisma.$executeRawUnsafe(`ALTER TABLE labels DROP FOREIGN KEY labels_project_id_fkey`);
    } catch {
      /* ignore */
    }
    try {
      await prisma.$executeRawUnsafe(`ALTER TABLE labels DROP INDEX labels_project_id_name_key`);
    } catch {
      /* ignore */
    }
    try {
      await prisma.$executeRawUnsafe(`ALTER TABLE labels DROP COLUMN project_id`);
    } catch {
      /* ignore */
    }

    // group_id NOT NULL + 索引
    await prisma.$executeRawUnsafe(
      `UPDATE labels SET group_id = (SELECT id FROM label_groups LIMIT 1) WHERE group_id IS NULL`
    );
    try {
      await prisma.$executeRawUnsafe(`ALTER TABLE labels MODIFY group_id INT NOT NULL`);
    } catch {
      /* ignore */
    }
    try {
      await prisma.$executeRawUnsafe(
        `ALTER TABLE labels ADD CONSTRAINT labels_group_id_fkey FOREIGN KEY (group_id) REFERENCES label_groups(id) ON DELETE CASCADE`
      );
    } catch {
      /* ignore */
    }
    try {
      await prisma.$executeRawUnsafe(
        `ALTER TABLE labels ADD UNIQUE KEY labels_group_id_name_key (group_id, name)`
      );
    } catch {
      /* ignore */
    }
  }

  // 新库：projects 尚无 label_group_id，且无旧 labels.project_id
  if (!(await columnExists('projects', 'label_group_id'))) {
    // 建默认组供后续 db push 前占位
    const def = await prisma.$queryRawUnsafe(
      `SELECT id FROM label_groups WHERE name = '默认标签组' LIMIT 1`
    );
    let gid = def[0]?.id;
    if (!gid) {
      await prisma.$executeRawUnsafe(
        `INSERT INTO label_groups (name, description, created_at, updated_at) VALUES ('默认标签组', '系统默认', NOW(3), NOW(3))`
      );
      const created = await prisma.$queryRawUnsafe(
        `SELECT id FROM label_groups WHERE name = '默认标签组'`
      );
      gid = created[0].id;
    }
    await prisma.$executeRawUnsafe(
      `ALTER TABLE projects ADD COLUMN label_group_id INT NULL`
    );
    await prisma.$executeRawUnsafe(
      `UPDATE projects SET label_group_id = ? WHERE label_group_id IS NULL`,
      Number(gid)
    );
  }

  // 确保所有项目都有 label_group_id
  const stillNull = await prisma.$queryRawUnsafe(
    `SELECT COUNT(*) AS c FROM projects WHERE label_group_id IS NULL`
  );
  if (Number(stillNull[0]?.c || 0) > 0) {
    let gid;
    const def = await prisma.$queryRawUnsafe(
      `SELECT id FROM label_groups ORDER BY id ASC LIMIT 1`
    );
    if (def[0]?.id) {
      gid = Number(def[0].id);
    } else {
      await prisma.$executeRawUnsafe(
        `INSERT INTO label_groups (name, description, created_at, updated_at) VALUES ('默认标签组', '系统默认', NOW(3), NOW(3))`
      );
      const created = await prisma.$queryRawUnsafe(
        `SELECT id FROM label_groups WHERE name = '默认标签组'`
      );
      gid = Number(created[0].id);
    }
    await prisma.$executeRawUnsafe(
      `UPDATE projects SET label_group_id = ? WHERE label_group_id IS NULL`,
      gid
    );
  }

  try {
    await prisma.$executeRawUnsafe(`ALTER TABLE projects MODIFY label_group_id INT NOT NULL`);
  } catch {
    /* ignore */
  }
  try {
    await prisma.$executeRawUnsafe(
      `ALTER TABLE projects ADD CONSTRAINT projects_label_group_id_fkey FOREIGN KEY (label_group_id) REFERENCES label_groups(id)`
    );
  } catch {
    /* ignore */
  }

  console.log('[migrate-label-groups] done');
}

main()
  .catch((e) => {
    console.error('[migrate-label-groups]', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
