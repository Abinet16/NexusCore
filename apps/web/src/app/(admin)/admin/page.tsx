import { redirect } from 'next/navigation';

/** `/admin` lands on the organizations list. */
export default function AdminIndexRoute() {
  redirect('/admin/organizations');
}
