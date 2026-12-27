import * as reservations from '../services/reservations.js';
import { ownerRoutes } from './ownerRoutes.js';

export function registerReservationRoutes(router) {
  const route = ownerRoutes(router, '/api/owner/reservations');

  route('GET', '', ({ db, user, today }) => ({ reservations: reservations.listReservations(db, user, today), as_of_date: today }));
  route('POST', '', ({ db, user, body, today }) => reservations.createReservation(db, user, body, today));
  route('GET', '/:id', ({ db, user, id, today }) => ({ reservation: reservations.reservationDetail(db, user, id, today), as_of_date: today }));
  route('PATCH', '/:id', ({ db, user, id, body, today }) => reservations.updateReservation(db, user, id, body, today));
  route('PATCH', '/:id/schedule', ({ db, user, id, body, today }) => reservations.scheduleHandover(db, user, id, body, today));
  route('PATCH', '/:id/checklist', ({ db, user, id, body, today }) => reservations.updateChecklist(db, user, id, body, today));

  route('GET', '/:id/match-candidates', ({ db, user, id, query, today }) => reservations.matchCandidates(db, user, id, query, today));
  route('POST', '/:id/match', ({ db, user, id, body, today }) => reservations.matchPayment(db, user, id, 0, body, today));
  route('POST', '/:id/payments', ({ db, user, id, body, today }) => reservations.logPayment(db, user, id, body, today));
  route('POST', '/:id/payments/:paymentId/verify',
    ({ db, user, id, params, body, today }) => reservations.verifyPayment(db, user, id, params.paymentId, body, today), { status: 200 });
  route('POST', '/:id/payments/:paymentId/match',
    ({ db, user, id, params, body, today }) => reservations.matchPayment(db, user, id, params.paymentId, body, today), { status: 200 });
  route('DELETE', '/:id/payments/:paymentId',
    ({ db, user, id, params, body, today }) => reservations.voidPayment(db, user, id, params.paymentId, body, today));

  route('POST', '/:id/complete', ({ db, user, id, body, today }) => reservations.completeHandover(db, user, id, body, today), { status: 200 });
  route('POST', '/:id/reopen', ({ db, user, id, body, today }) => reservations.reopenReservation(db, user, id, body, today), { status: 200 });
  route('POST', '/:id/refund-cancel', ({ db, user, id, body, today }) => reservations.refundCancel(db, user, id, body, today), { status: 200 });
}
