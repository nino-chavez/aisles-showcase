import {expect,it} from 'vitest';
import {exactReviewHref,previewReturnHref} from './preview-view';
it('preserves page, shopper, arm and view across an exact-preview visit with a store-bound return',()=>{
 const selected={table:'v1',page:'home',shopper:'deciding',arm:'table',view:'walkthrough' as const,step:2,render:'render-old'};
 const href=exactReviewHref('store-a','render-old','pages/home/deciding/arm.html',selected);
 const url=new URL(href,'https://console.test');
 expect(url.searchParams.get('page')).toBe('previews/pages/home/deciding/arm.html');
 const back=new URL(previewReturnHref('store-a','render-old',url.searchParams.get('from')),'https://console.test');
 expect(back.pathname).toBe('/stores/store-a/preview');
 expect(Object.fromEntries(back.searchParams)).toEqual({...selected,step:'2'});
 expect(previewReturnHref('store-a','render-old','return=https://evil.test&render=foreign&page=home')).toBe('/stores/store-a/preview?page=home&render=render-old');
});
