import { Link } from '@/i18n/navigation';
import { setRequestLocale } from 'next-intl/server';
import { pageMetadata } from '@/lib/seo';
import { loadMdxContent } from '@/lib/mdx';
import { MdxContent } from '@/components/docs/MdxContent';

export const metadata = pageMetadata('/docs/unipack');

const pages = [
  { href: '/docs/unipack/playback', title: 'Playback', emoji: '🎵', ko: '공통 연주·중단·설정·자동 맞춤 동작 기준', en: 'Controls, settings and auto-fit' },
  { href: '/docs/unipack/info', title: 'info', emoji: '📄', ko: 'UniPack의 메타데이터를 정의하는 필수 파일', en: 'Required pack metadata' },
  { href: '/docs/unipack/sounds', title: 'sounds/', emoji: '📁', ko: '사운드 파일을 저장하는 폴더', en: 'Sound files' },
  { href: '/docs/unipack/key-sound', title: 'keySound', emoji: '📄', ko: '버튼과 사운드 파일의 매핑을 정의하는 필수 파일', en: 'Required sound assignments' },
  { href: '/docs/unipack/key-led', title: 'keyLED/', emoji: '📁', ko: 'LED 애니메이션 파일을 저장하는 폴더 (선택)', en: 'LED animations (optional)' },
  { href: '/docs/unipack/auto-play', title: 'autoPlay', emoji: '📄', ko: '자동 연주 시퀀스를 정의하는 파일 (선택)', en: 'Auto-play sequence (optional)' },
];

export default async function UnipackDocsPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  const language = locale === 'ko' ? 'ko' : 'en';
  const source = loadMdxContent(language, 'unipack');

  return (
    <div className="max-w-4xl mx-auto px-4 md:px-6 py-16">
      <Link
        href="/docs"
        className="text-sm text-muted-foreground hover:text-accent transition-colors mb-6 inline-block"
      >
        &larr; {language === 'ko' ? '문서' : 'Docs'}
      </Link>

      <h1 className="text-3xl md:text-4xl font-bold mb-4">UniPack</h1>

      <div className="prose prose-invert max-w-none mb-12">
        <MdxContent source={source} />
      </div>

      <div className="grid gap-3">
        {pages.map((page) => (
          <Link
            key={page.href}
            href={page.href}
            className="flex items-center gap-4 p-4 rounded-xl border border-border hover:border-accent/30 transition-colors group"
          >
            <span className="text-2xl">{page.emoji}</span>
            <div>
              <h3 className="font-semibold text-foreground group-hover:text-accent transition-colors">
                {page.title}
              </h3>
              <p className="text-sm text-muted-foreground">{page[language]}</p>
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
}
