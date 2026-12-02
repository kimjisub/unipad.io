'use client';

import { useEffect } from 'react';

import { recordHomeStartClicks } from '@/lib/analytics/homeStartClicks';
import { logAnalyticsEvent } from '@/lib/analytics/logAnalyticsEvent';

/**
 * 첫 화면 세 시작 버튼(웹 연주·Google Play·App Store)을 누를 때마다 분석 기록으로 남긴다.
 * 아무것도 그리지 않고 누름을 듣기만 해서, 기록이 실패하거나 막혀도 링크 이동은 그대로다.
 */
export function HomeStartClicks({ rootId }: { rootId: string }) {
	useEffect(() => {
		const root = document.getElementById(rootId);
		if (!root) return;
		return recordHomeStartClicks(root, (name) => logAnalyticsEvent(name));
	}, [rootId]);
	return null;
}
