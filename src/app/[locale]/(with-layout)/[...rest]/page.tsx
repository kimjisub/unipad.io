import { notFound } from 'next/navigation';

// Any address no other page matches ends here, so it is answered inside the site's own
// header and footer (the group's not-found page) instead of the framework's bare page.
export default function UnknownPage() {
  notFound();
}
