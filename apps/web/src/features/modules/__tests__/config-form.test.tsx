/** @jest-environment jsdom */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { jsonResponse, mockFetch, renderWithProviders } from '@/test/render';
import { apiError, ORG_ID } from '@/test/workspace';

import { ModuleConfigForm } from '../config-form';
import { configSchema } from './fixtures';

const URL = `/api/v1/orgs/${ORG_ID}/modules/crm/configuration`;
const render = (props: Partial<React.ComponentProps<typeof ModuleConfigForm>> = {}) =>
  renderWithProviders(
    <ModuleConfigForm
      orgId={ORG_ID}
      moduleKey="crm"
      schema={configSchema}
      values={{ title: 'Sales' }}
      canManage
      {...props}
    />,
  );

describe('ModuleConfigForm', () => {
  it('renders labelled controls with current values and defaults', async () => {
    mockFetch({});
    render();
    expect(await screen.findByLabelText(/Display title/)).toHaveValue('Sales');
    expect(screen.getByLabelText(/Page size/)).toHaveValue('20');
    expect(screen.getByRole('switch', { name: /Notify/ })).toBeChecked();
    expect(screen.getByLabelText(/Mode/)).toBeInTheDocument();
  });

  it('validates required and length rules before saving', async () => {
    const { fn } = mockFetch({});
    const user = userEvent.setup({ delay: null });
    const onSaved = jest.fn();
    render({ values: {}, onSaved });
    await user.click(screen.getByRole('button', { name: 'Save configuration' }));
    expect(await screen.findByText('Display title is required.')).toBeInTheDocument();
    await user.type(screen.getByLabelText(/Display title/), 'ab');
    expect(await screen.findByText(/at least 3 characters/)).toBeInTheDocument();
    expect(fn).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('rejects invalid JSON in object fields', async () => {
    mockFetch({});
    const user = userEvent.setup({ delay: null });
    render();
    await user.type(screen.getByLabelText(/Extra/), '{{');
    await user.click(screen.getByRole('button', { name: 'Save configuration' }));
    expect(await screen.findByText('Extra must be valid JSON.')).toBeInTheDocument();
  });

  it('saves the values through PUT /configuration', async () => {
    const { calls } = mockFetch({ [`PUT ${URL}`]: () => jsonResponse(200, { data: { values: {} } }) });
    const user = userEvent.setup({ delay: null });
    const onSaved = jest.fn();
    render({ onSaved });
    await user.clear(screen.getByLabelText(/Display title/));
    await user.type(screen.getByLabelText(/Display title/), 'Pipeline');
    await user.click(screen.getByRole('button', { name: 'Save configuration' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({
      values: { title: 'Pipeline', pageSize: 20, notify: true },
    });
  });

  it('maps server validation details onto the field', async () => {
    mockFetch({
      [`PUT ${URL}`]: () =>
        jsonResponse(422, {
          error: {
            ...apiError('VALIDATION_FAILED').error,
            details: [{ field: 'values.pageSize', code: 'maximum', message: 'must be <= 100' }],
          },
        }),
    });
    const user = userEvent.setup({ delay: null });
    render();
    await user.click(screen.getByRole('button', { name: 'Save configuration' }));
    expect(await screen.findByText('must be <= 100')).toBeInTheDocument();
  });

  it('shows a general error for other failures', async () => {
    mockFetch({ [`PUT ${URL}`]: () => jsonResponse(403, apiError('PERMISSION_DENIED')) });
    const user = userEvent.setup({ delay: null });
    render();
    await user.click(screen.getByRole('button', { name: 'Save configuration' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('You do not have permission');
  });

  it('is read-only without modules.manage', () => {
    render({ canManage: false });
    expect(screen.queryByRole('button', { name: 'Save configuration' })).toBeNull();
    expect(screen.getByLabelText(/Display title/)).toBeDisabled();
  });

  it('explains when the module has nothing to configure', () => {
    render({ schema: null });
    expect(screen.getByText('This module has no configurable settings.')).toBeInTheDocument();
  });
});
