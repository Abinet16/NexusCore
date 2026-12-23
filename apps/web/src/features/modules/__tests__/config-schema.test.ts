import { ConfigJsonError, fieldsFromSchema, fromFormValues, toFormValues } from '../config-schema';
import { configSchema } from './fixtures';

describe('config schema', () => {
  const fields = fieldsFromSchema(configSchema);

  it('maps schema properties to field kinds', () => {
    expect(fields.map((f) => [f.name, f.kind, f.required])).toEqual([
      ['title', 'text', true],
      ['pageSize', 'number', false],
      ['notify', 'switch', false],
      ['mode', 'select', false],
      ['labels', 'tags', false],
      ['extra', 'json', false],
    ]);
    expect(fields[0]).toMatchObject({ label: 'Display title', minLength: 3, maxLength: 20 });
    expect(fields[1]).toMatchObject({ integer: true, min: 5, max: 100, label: 'Page size' });
  });

  it('returns no fields without a schema or properties', () => {
    expect(fieldsFromSchema(null)).toEqual([]);
    expect(fieldsFromSchema({ type: 'object' })).toEqual([]);
  });

  it('applies schema defaults and renders json as text', () => {
    expect(toFormValues(fields, { title: 'Hi', extra: { a: 1 } })).toEqual({
      title: 'Hi',
      pageSize: 20,
      notify: true,
      extra: '{\n  "a": 1\n}',
    });
  });

  it('builds the payload: omits empties, parses json, keeps unknown keys', () => {
    expect(
      fromFormValues(
        fields,
        { title: 'Hello', pageSize: 10, mode: '', labels: [], extra: '{"b":2}' },
        { legacy: true },
      ),
    ).toEqual({ legacy: true, title: 'Hello', pageSize: 10, extra: { b: 2 } });
    expect(() => fromFormValues(fields, { title: 'x', extra: '{' }, {})).toThrow(ConfigJsonError);
  });
});
