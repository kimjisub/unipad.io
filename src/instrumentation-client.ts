// Next runs this in the browser before the page becomes interactive, so it is in place before any link loads a page.
import { holdLoadFailuresWhileLeaving } from '@/lib/leavingPageLoads';

holdLoadFailuresWhileLeaving();
