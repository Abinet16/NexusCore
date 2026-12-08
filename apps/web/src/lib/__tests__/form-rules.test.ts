import { createOrganizationRequestSchema, signUpFormSchema } from '@nexuscore/contracts';

import { zodIssue, zodRule } from '../form-rules';

type Validator = (rule: unknown, value: unknown) => Promise<void>;
const validatorOf = (rule: ReturnType<typeof zodRule>) => (rule as { validator: Validator }).validator;

describe('zod-backed form rules (shared contracts schemas)', () => {
  it('reports the first issue with the field label', () => {
    expect(zodIssue(signUpFormSchema.shape.password, 'short', 'Password')).toBe(
      'Password must be at least 10 characters',
    );
    expect(zodIssue(signUpFormSchema.shape.email, 'not-an-email', 'Email')).toBe('Email must be a valid email address');
    expect(zodIssue(signUpFormSchema.shape.email, 'a@b.co', 'Email')).toBeNull();
  });

  it('validates through Ant Design validators and honours optional fields', async () => {
    const slug = validatorOf(zodRule(createOrganizationRequestSchema.shape.slug, 'URL', { optional: true }));
    await expect(slug({}, '')).resolves.toBeUndefined();
    await expect(slug({}, 'acme-inc')).resolves.toBeUndefined();
    await expect(slug({}, 'admin')).rejects.toThrow('URL is reserved');
    await expect(slug({}, 'Bad Slug')).rejects.toThrow(/lower-case/);
    const name = validatorOf(zodRule(createOrganizationRequestSchema.shape.name, 'Name'));
    await expect(name({}, undefined)).rejects.toThrow('Name is required');
  });
});
