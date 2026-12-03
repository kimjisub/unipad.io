'use client';

import { useEffect } from 'react';

import { holdPress, recordHomeStartClicks, tabStorage } from '@/lib/analytics/homeStartClicks';
import { logAnalyticsEvent } from '@/lib/analytics/logAnalyticsEvent';
import { rememberAnalyticsOptOut } from '@/lib/analytics/collectionPolicy';

/**
 * 첫 화면 세 시작 버튼(웹 연주·Google Play·App Store)을 누를 때마다 분석 기록으로 남긴다.
 * 아무것도 그리지 않고 누름을 듣기만 해서, 기록이 실패하거나 막혀도 링크 이동은 그대로다.
 * 이 탭에서 연주 화면으로 넘어가는 웹 연주 누름은 이 탭의 세션 저장소에 남겨 두고 연주 화면이 보낸다.
 * 분석이 준비되기 전에 첫 화면이 사라지면 기다리던 기록도 함께 사라지기 때문이다.
 * 저장소를 쓸 수 없으면 다른 버튼처럼 바로 보낸다.
 * 넘기기 전에 이 주소의 수집 차단 표시(`?no_analytics=1`)를 먼저 남긴다. 분석 준비를 기다리지 않아야
 * 연주 화면도 차단된 방문임을 안다. 차단 표시를 남기지 못하면 넘기지 않고 이 화면에서 보낸다.
 */
export function HomeStartClicks({ rootId }: { rootId: string }) {
	useEffect(() => {
		const root = document.getElementById(rootId);
		if (!root) return;
		return recordHomeStartClicks(
			root,
			(name) => logAnalyticsEvent(name),
			(name) => rememberAnalyticsOptOut(window) && holdPress(tabStorage(window), name),
		);
	}, [rootId]);
	return null;
}
