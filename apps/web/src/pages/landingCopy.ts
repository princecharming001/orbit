/**
 * What the landing page says about connecting and about privacy, for the two ways Orbit runs. With Google sign-in set up
 * (`google`, an Orbit account) LinkedIn, Gmail and Calendar connect through their own sign-ins. Without it (the browser
 * alone) Orbit signs in to nothing: the student uploads the LinkedIn connections file, everything is saved in this
 * browser, and every message is sent by the student. The page tells one story for each, never the one for the other.
 */
import { claudeFaqAnswer } from '../components/settings/claudeAvailability';

/** The first step's line: how Orbit learns who the student knows. */
export function connectText(google: boolean): string {
  return google
    ? 'Sign in to LinkedIn, and Gmail and Calendar if you like. Orbit learns who you know and how well.'
    : 'Upload your LinkedIn connections file. Orbit learns who you know and how well.';
}

/** The line beside the privacy heading. */
export function privacyLine(google: boolean): string {
  return google
    ? "The people, notes and drafts you keep in Orbit live in your browser. Gmail, Calendar and LinkedIn connect only if you choose, through each one's own sign-in."
    : 'The people, notes and drafts you keep in Orbit are saved in this browser. Orbit does not sign in to your LinkedIn, email or calendar: you send each message yourself.';
}

export type PromiseKey = 'sent' | 'pace' | 'browser' | 'wipe';

/** The four promises under the privacy heading. */
export function promises(google: boolean): { key: PromiseKey; title: string; text: string }[] {
  return [
    {
      key: 'sent',
      title: 'Nothing is sent without you',
      text: 'Orbit drafts; you read, edit and send. What goes out is exactly the text you approved.',
    },
    google
      ? {
          key: 'pace',
          title: 'LinkedIn-safe limits',
          text: 'At most 10 LinkedIn messages a day, three days between messages to one person, and a warm-up before writing to a stranger.',
        }
      : {
          key: 'pace',
          title: 'No LinkedIn login',
          text: 'Orbit never signs in to your LinkedIn. You upload your connections file and send each message yourself.',
        },
    {
      key: 'browser',
      title: 'Kept in your browser',
      text: 'Your people, notes and drafts are saved on this device. Orbit reads your network only to find people worth meeting.',
    },
    {
      key: 'wipe',
      title: 'Yours to take or wipe',
      text: 'Export or delete everything from Settings, any time. Anyone can ask to be left out of research.',
    },
  ];
}

/** The questions students ask before starting, with answers that fit how this copy of Orbit runs. */
export function faqItems(google: boolean): [string, string][] {
  const linkedinSafe: [string, string] = google
    ? [
        'Is it safe for my LinkedIn account?',
        'Orbit keeps to LinkedIn limits: at most 10 LinkedIn messages a day, three days between messages to one person, and nothing goes until you press Send.',
      ]
    : [
        'Is it safe for my LinkedIn account?',
        'Orbit never signs in to your LinkedIn. You download your connections file from LinkedIn and upload it here, and you send each message yourself.',
      ];
  const linkedinData: [string, string] = google
    ? [
        'What happens to my LinkedIn data?',
        "You connect your LinkedIn account. Your connections are only used to find people worth meeting. If you turn on public search, Orbit's home page can also show the job titles and companies of people you know, never a name.",
      ]
    : [
        'What happens to my LinkedIn data?',
        'You upload your connections file. It is saved in this browser and only used to find people worth meeting.',
      ];
  const vsClaude: [string, string] = [
    'Why would I use this when I have Claude?',
    google
      ? 'Claude starts every chat knowing nothing about you. Orbit reads your LinkedIn, and Gmail and Calendar if you connect them, so it knows who you actually know and how well. It finds the warmest way in to the person you want to meet, writes from your real history with them, and remembers every follow-up.'
      : 'Claude starts every chat knowing nothing about you. Orbit reads your LinkedIn connections, so it knows who you actually know. It finds the warmest way in to the person you want to meet, writes from what you know about them, and remembers every follow-up.',
  ];
  return [
    [
      'Does Orbit send messages for me?',
      'Never on its own. Orbit writes the draft; you read, change what you like, and send it from your own account.',
    ],
    [
      'Who should I reach out to first?',
      'Orbit ranks people by how well their role and company fit your goals and how easy they are to reach: alumni, people you already know, and people one introduction away.',
    ],
    linkedinSafe,
    linkedinData,
    [
      'Can I look around before connecting anything?',
      "Yes. Try the demo opens Orbit on a made-up student's season: their network, drafts, board and prep, with nothing real in it.",
    ],
    ['Do I need an AI key?', claudeFaqAnswer()],
    vsClaude,
  ];
}
