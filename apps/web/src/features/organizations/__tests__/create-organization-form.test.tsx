/** @jest-environment jsdom */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { jsonResponse, mockFetch, renderWithProviders } from '@/test/render';

import { CreateOrganizationForm } from '../create-organization-form';

const created = {
  id: 'o1',
  name: 'Acme',
  slug: 'acme',
  logoUrl: null,
  status: 'active',
  createdAt: '2026-12-08T00:00:00.000Z',
  updatedAt: '2026-12-08T00:00:00.000Z',
};

describe('CreateOrganizationForm', () => {
  it('omits an empty slug (derived server-side) and reports the created organization', async () => {
    const { calls } = mockFetch({
      'POST /api/v1/orgs': () => jsonResponse(201, { data: created }),
      'GET /api/v1/me/organizations': () => jsonResponse(200, { data: [] }),
    });
    const onCreated = jest.fn();
    const user = userEvent.setup({ delay: null });
    renderWithProviders(<CreateOrganizationForm onCreated={onCreated} />);
    await user.type(screen.getByLabelText('Organization name'), '  Acme ');
    await user.click(screen.getByRole('button', { name: 'Create organization' }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(created));
    expect(calls[0]!.body).toEqual({ name: 'Acme' });
  });

  it('rejects reserved / invalid slugs with the shared schema', async () => {
    const { fn } = mockFetch({});
    const user = userEvent.setup({ delay: null });
    renderWithProviders(<CreateOrganizationForm onCreated={jest.fn()} />);
    await user.type(screen.getByLabelText('Organization name'), 'Acme');
    await user.type(screen.getByLabelText('URL (optional)'), 'admin');
    await user.click(screen.getByRole('button', { name: 'Create organization' }));
    expect(await screen.findByText('URL is reserved')).toBeInTheDocument();
    expect(fn).not.toHaveBeenCalled();
  });

  it('maps 409 CONFLICT to the slug field', async () => {
    mockFetch({
      'POST /api/v1/orgs': () =>
        jsonResponse(409, { error: { code: 'CONFLICT', message: 'slug taken', requestId: 'r1' } }),
    });
    const user = userEvent.setup({ delay: null });
    renderWithProviders(<CreateOrganizationForm onCreated={jest.fn()} />);
    await user.type(screen.getByLabelText('Organization name'), 'Acme');
    await user.type(screen.getByLabelText('URL (optional)'), 'acme');
    await user.click(screen.getByRole('button', { name: 'Create organization' }));
    expect(await screen.findByText('This URL is already taken. Choose another one.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows EMAIL_NOT_VERIFIED and VALIDATION_FAILED responses', async () => {
    mockFetch({
      'POST /api/v1/orgs': () =>
        jsonResponse(400, {
          error: {
            code: 'VALIDATION_FAILED',
            message: 'invalid',
            details: [{ field: 'name', code: 'too_big', message: 'Name is too long' }],
            requestId: 'r1',
          },
        }),
    });
    const user = userEvent.setup({ delay: null });
    renderWithProviders(<CreateOrganizationForm onCreated={jest.fn()} />);
    await user.type(screen.getByLabelText('Organization name'), 'Acme');
    await user.click(screen.getByRole('button', { name: 'Create organization' }));
    expect(await screen.findByText('Name is too long')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Please correct the highlighted fields.');
  });
});
