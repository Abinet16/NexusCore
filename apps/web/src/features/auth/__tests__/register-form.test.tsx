/** @jest-environment jsdom */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { authClientMock, authError } from '@/test/auth-client-mock';
import { router } from '@/test/next-navigation';
import { renderWithProviders } from '@/test/render';

import { RegisterForm } from '../register-form';

jest.mock('@/lib/auth-client', () => jest.requireActual('@/test/auth-client-mock').authClientModule);
jest.mock('next/navigation', () => jest.requireActual('@/test/next-navigation').navigationModule);

async function fill(values: { name: string; email: string; password: string; confirm: string }) {
  const user = userEvent.setup({ delay: null });
  await user.type(screen.getByLabelText('Full name'), values.name);
  await user.type(screen.getByLabelText('Work email'), values.email);
  await user.type(screen.getByLabelText('Password'), values.password);
  await user.type(screen.getByLabelText('Confirm password'), values.confirm);
  await user.click(screen.getByRole('button', { name: 'Create account' }));
}

describe('RegisterForm', () => {
  it('enforces the password policy and confirmation client-side', async () => {
    renderWithProviders(<RegisterForm />);
    await fill({ name: 'Ada', email: 'ada@example.test', password: 'short', confirm: 'different' });
    expect(await screen.findByText('Password must be at least 10 characters')).toBeInTheDocument();
    expect(await screen.findByText('The passwords do not match')).toBeInTheDocument();
    expect(authClientMock.signUp.email).not.toHaveBeenCalled();
  });

  it('signs up (normalised email) and goes to "check your inbox"', async () => {
    renderWithProviders(<RegisterForm />);
    await fill({
      name: '  Ada Lovelace ',
      email: 'Ada@Example.test',
      password: 'correct-horse-battery',
      confirm: 'correct-horse-battery',
    });
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/verify-email?email=ada%40example.test'));
    expect(authClientMock.signUp.email).toHaveBeenCalledWith({
      name: 'Ada Lovelace',
      email: 'ada@example.test',
      password: 'correct-horse-battery',
      callbackURL: '/verify-email?status=verified',
    });
  });

  it('keeps ?next= (invitation) through verification and the sign-in link', async () => {
    renderWithProviders(<RegisterForm next="/invitations/t1" />);
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login?next=%2Finvitations%2Ft1');
    await fill({
      name: 'Ada',
      email: 'ada@example.test',
      password: 'correct-horse-battery',
      confirm: 'correct-horse-battery',
    });
    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith('/verify-email?email=ada%40example.test&next=%2Finvitations%2Ft1'),
    );
    expect(authClientMock.signUp.email).toHaveBeenCalledWith(
      expect.objectContaining({ callbackURL: '/verify-email?status=verified&next=%2Finvitations%2Ft1' }),
    );
  });

  it('shows server-side rejections', async () => {
    authClientMock.signUp.email.mockResolvedValueOnce(authError(400, 'PASSWORD_TOO_SHORT'));
    renderWithProviders(<RegisterForm />);
    await fill({
      name: 'Ada',
      email: 'ada@example.test',
      password: 'correct-horse-battery',
      confirm: 'correct-horse-battery',
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('The password is too short.');
    expect(router.push).not.toHaveBeenCalled();
  });
});
