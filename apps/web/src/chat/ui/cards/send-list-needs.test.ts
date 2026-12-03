import { describe, expect, it } from 'vitest';
import { stillNeeds } from './SendList';

describe('what a draft in a card still needs (CA-21)', () => {
  it('names the resume only while none is attached', () => {
    expect(stillNeeds({ needsInput: ['resume'], attachments: [] })).toEqual(['resume']);
    expect(stillNeeds({ needsInput: ['resume'] })).toEqual(['resume']);
    expect(
      stillNeeds({
        needsInput: ['resume'],
        attachments: [{ name: 'Lena-resume.pdf', fileId: 'f1', size: 1, type: 'application/pdf' }],
      } as never),
    ).toEqual([]);
  });

  it('keeps every other thing it asks for, with or without a file', () => {
    const file = [{ name: 'r.pdf', fileId: 'f1', size: 1, type: 'application/pdf' }] as never;
    expect(stillNeeds({ needsInput: ['connection', 'resume'], attachments: file })).toEqual(['connection']);
    expect(stillNeeds({ needsInput: undefined })).toEqual([]);
  });
});
