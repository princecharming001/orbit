import type { SlotsResponse } from '@orbit/core/server/api';
import { findPerson } from '../network/find.ts';
import { joined, line } from '../text.ts';
import { tool } from '../tool.ts';

export const getFreeTimes = tool<{ person?: string; count?: number }>({
  name: 'get_free_times',
  title: 'Get free times',
  description:
    "Free 30-minute times in the student's calendar over the next days, to offer in a message. With a person, the times are written in that person's time zone.",
  input: {
    type: 'object',
    properties: {
      person: { type: 'string', maxLength: 120, description: 'Who the times are for: a name or id.' },
      count: { type: 'integer', minimum: 1, maximum: 5, description: 'How many. Default 3.' },
    },
    additionalProperties: false,
  },
  scope: 'read',
  hints: { readOnly: true },
  async run(c, a) {
    const personId = a.person ? (await findPerson(c, a.person)).person.id : undefined;
    const r = await c.route<SlotsResponse>('/calendar/slots', { personId, count: a.count });
    if (!r.slots.length) return { text: 'No free 30-minute times in the next days.' };
    return {
      text: joined(
        `Free times (${line(r.tz, 40)}):`,
        ...r.slots.map((s) => `- ${s.label}`),
        'Copy them into the message exactly as written.',
      ),
    };
  },
});
