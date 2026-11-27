import * as bcrypt from 'bcryptjs';
import { AppDataSource } from './data-source';
import { Project, Scene, User, Workspace, WorkspaceMember } from '../entities';

async function seed() {
  if (process.env.NODE_ENV === 'production') throw new Error('The sample workspace is available only in development.');
  const email = process.env.NAVITARA_SEED_EMAIL?.trim().toLowerCase();
  const password = process.env.NAVITARA_SEED_PASSWORD;
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !password || password.length < 8 || Buffer.byteLength(password) > 72) {
    throw new Error('Set NAVITARA_SEED_EMAIL and NAVITARA_SEED_PASSWORD (8–72 UTF-8 bytes).');
  }
  await AppDataSource.initialize();
  try {
    await AppDataSource.runMigrations();
    await AppDataSource.transaction(async (manager) => {
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['navitara.seed:' + email]);
      let user = await manager.findOneBy(User, { email });
      if (user && !(await bcrypt.compare(password, user.passwordHash))) {
        throw new Error('The existing development account uses a different password.');
      }
      if (!user) user = await manager.save(User, manager.create(User, { email, passwordHash: await bcrypt.hash(password, 11), name: 'Demo creator' }));
      const sample = await manager.findOneBy(Workspace, { ownerId: user.id, name: 'NAVITARA sample workspace' });
      if (sample) return;
      const workspace = await manager.save(Workspace, manager.create(Workspace, {
        name: 'NAVITARA sample workspace', ownerId: user.id,
        settings: { monthlyBudgetCredits: 0, dailyGenerationLimit: 5 },
      }));
      await manager.save(WorkspaceMember, manager.create(WorkspaceMember, { workspaceId: workspace.id, userId: user.id, role: 'owner' }));
      const project = await manager.save(Project, manager.create(Project, {
        workspaceId: workspace.id, createdBy: user.id, title: 'Light along the coast', topic: 'How light changes at sunset',
        targetDuration: 12, config: { captionStyle: 'classic' },
      }));
      const lines = ['Light changes as the sun moves toward the horizon.', 'Watch the reflections on the shoreline as the last light fades.'];
      await manager.save(Scene, lines.map((narration, index) => manager.create(Scene, {
        projectId: project.id, position: index, duration: 6,
        narration, title: index === 0 ? 'Opening' : 'Reflections', transition: 'none',
      })));
    });
    console.log('Sample workspace is ready. Sign in with the configured development account.');
  } finally {
    await AppDataSource.destroy();
  }
}

seed().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Could not seed the development workspace.');
  process.exitCode = 1;
});
