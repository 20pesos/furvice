import { markRead, markReviewed, reminderFeed, snoozeReminder } from '../services/reminders.js';
import { ownerRoutes } from './ownerRoutes.js';

export function registerReminderRoutes(router) {
  const route = ownerRoutes(router, '/api/owner/reminders', { keyRequired: false, status: 200 });
  route('GET', '', ({ db, user, today, query }) => reminderFeed(db, user, today, { later: query.get('later') === '1' }));
  route('POST', '/review/:id', ({ db, owner, id, body }) => markReviewed(db, owner, id, body));
  route('POST', '/:key/snooze', ({ db, user, today, params, body }) => snoozeReminder(db, user, today, params.key, body));
  route('POST', '/:key/read', ({ db, user, today, params, body }) => markRead(db, user, today, params.key, body));
}
