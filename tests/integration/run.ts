import { run, withTestServices } from './services';

withTestServices(async () => {
  run('run', 'db:migrate');

  // Load application clients only after configuring the disposable services.
  const { pool } = await import('../../src/platform/db/client.js');
  const { closeCache } = await import('../../src/platform/cache/cache.js');
  try {
    await pool.query(`
      INSERT INTO users (telegram_id, alternative_usernames, enable_mentions, enable_merits)
      VALUES (42, '{}', true, false);
      INSERT INTO boards (board_id, name) VALUES (1, 'Test');
      INSERT INTO advanced_matches (telegram_id) VALUES (42);
      INSERT INTO advanced_match_boards (advanced_match_id, board_id) SELECT id, 1 FROM advanced_matches;
      INSERT INTO posts (post_id, topic_id, title, author, author_uid, content, date, boards, notified_to)
      VALUES (42, 13, 'Topic', 'Author', 10, 'Text', now(), '{}', '{12,13}');
      INSERT INTO topics (topic_id, post_id) VALUES (13, 42);
    `);
    const { notificationRegressions } = await import('./notification-regressions.js');
    await notificationRegressions();
  } finally {
    await Promise.all([closeCache(), pool.end()]);
  }
})
  .then(() => console.log('Notification integration checks passed.'))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
