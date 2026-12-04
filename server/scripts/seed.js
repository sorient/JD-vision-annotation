require('dotenv').config({ path: require('path').resolve(__dirname, '../../.env') });
const bcrypt = require('bcryptjs');
const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();

const DEFAULT_PASSWORD = 'Junduo123..';

async function main() {
  const username = process.env.ADMIN_USERNAME || 'admin';
  const password = process.env.ADMIN_PASSWORD || DEFAULT_PASSWORD;
  const passwordHash = await bcrypt.hash(password, 10);
  const admin = await prisma.user.upsert({
    where: { username },
    update: { passwordHash, role: 'admin' },
    create: { username, passwordHash, role: 'admin' },
  });

  for (const [name, role] of [
    ['annotator', 'annotator'],
    ['viewer', 'viewer'],
  ]) {
    const hash = await bcrypt.hash(DEFAULT_PASSWORD, 10);
    await prisma.user.upsert({
      where: { username: name },
      update: { passwordHash: hash, role },
      create: { username: name, passwordHash: hash, role },
    });
  }

  console.log(
    `Seed OK. admin=${admin.username}; annotator; viewer — 默认密码见环境变量/SOP（ADMIN_PASSWORD）`
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
