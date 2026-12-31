import { getTranslations } from 'next-intl/server';

import { Link } from '@/i18n/navigation';

// Next adds `noindex` and answers 404 for every page that ends here.
export default async function NotFound() {
  const t = await getTranslations('notFound');

  return (
    <div className="max-w-4xl mx-auto px-4 md:px-6 py-24 flex flex-col items-start gap-8">
      <h1 className="text-3xl md:text-4xl font-bold">{t('title')}</h1>
      <Link
        href="/"
        className="inline-flex min-h-[3.25rem] items-center justify-center rounded-xl bg-accent px-[min(1.5rem,24px)] py-2 text-center text-[1.0625rem] font-semibold leading-tight text-accent-foreground transition-colors hover:bg-accent/90"
      >
        {t('home')}
      </Link>
    </div>
  );
}
