import type { Metadata } from 'next';
import { setRequestLocale, getTranslations } from 'next-intl/server';

import { CtaSection } from '@/components/introduce/CtaSection';
import { FaqSection } from '@/components/introduce/FaqSection';
import { HeroSection } from '@/components/introduce/HeroSection';
import { MakeSection } from '@/components/introduce/MakeSection';
import { ChooseSection, PracticeSection } from '@/components/introduce/ScreenSections';
import { VisitorStoreScope } from '@/components/introduce/VisitorStoreScope';
import { pageMetadata } from '@/lib/seo';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'hero' });
  const title = `UniPad — ${t('tagline')}`;
  const description = t('metaDescription');

  return {
    title,
    description,
    ...pageMetadata(''),
    openGraph: {
      title,
      description,
    },
    twitter: {
      title,
      description,
    },
  };
}

export default async function Home({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);

  const tFaq = await getTranslations('faq');
  const tHero = await getTranslations('hero');

  const faqItems = ['0', '1', '2', '3', '4', '5', '6', '7'].map((key) => ({
    '@type': 'Question' as const,
    name: tFaq(`items.${key}.q`),
    acceptedAnswer: {
      '@type': 'Answer' as const,
      text: tFaq(`items.${key}.a`),
    },
  }));

  const jsonLd = [
    {
      '@context': 'https://schema.org',
      '@type': 'SoftwareApplication',
      name: 'UniPad',
      applicationCategory: 'MultimediaApplication',
      operatingSystem: 'Android, iOS, Web',
      offers: {
        '@type': 'Offer',
        price: '0',
        priceCurrency: 'USD',
      },
      aggregateRating: {
        '@type': 'AggregateRating',
        ratingValue: '4.0',
        ratingCount: '100000',
      },
      description: tHero('metaDescription'),
    },
    {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: faqItems,
    },
  ];

  return (
    <VisitorStoreScope className="flex min-h-screen flex-col">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />
      <HeroSection />
      <ChooseSection />
      <PracticeSection />
      <MakeSection />
      <FaqSection />
      <CtaSection />
    </VisitorStoreScope>
  );
}
