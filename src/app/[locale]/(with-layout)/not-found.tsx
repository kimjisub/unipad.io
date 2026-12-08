import { getTranslations } from 'next-intl/server';

import { LARGE_BUTTON_CLASS, LARGE_BUTTON_PADDING_X_CLASS } from '@/components/introduce/StoreButtons';
import { Link } from '@/i18n/navigation';

// Next adds `noindex` and answers 404 for every page that ends here.
export default async function NotFound() {
  const t = await getTranslations('notFound');

  return (
    <div className="max-w-4xl mx-auto px-4 md:px-6 py-24 flex flex-col items-start gap-8">
      <h1 className="text-3xl md:text-4xl font-bold">{t('title')}</h1>
      <Link
        href="/"
        className={`${LARGE_BUTTON_CLASS} ${LARGE_BUTTON_PADDING_X_CLASS} bg-accent text-accent-foreground hover:bg-accent/90`}
      >
        {t('home')}
      </Link>
    </div>
  );
}
