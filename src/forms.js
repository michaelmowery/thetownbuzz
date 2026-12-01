// Feedback, Report a problem and Suggest links. They all open our own form at /feedback
// on the same site (see feedback.js); submissions land in the admin's Feedback inbox.
// Every link on the site comes from here.

/** What someone is sending us: id -> the words on the form. */
export const KIND = {
  feedback: 'General feedback',
  problem: 'Report a problem',
  resource: 'Suggest a local resource',
  town: 'Suggest a new town',
};

/** Link to the form, optionally with what it's about picked already. */
export const feedbackUrl = ({ kind } = {}) => (kind && kind !== 'feedback' ? `/feedback?kind=${kind}` : '/feedback');

/** The four form links a page uses. The form knows the town from the site it is on. */
export function formLinks() {
  return {
    suggestUrl: feedbackUrl({ kind: 'resource' }),
    suggestTownUrl: feedbackUrl({ kind: 'town' }),
    feedbackUrl: feedbackUrl(),
    supportUrl: feedbackUrl({ kind: 'problem' }),
  };
}
