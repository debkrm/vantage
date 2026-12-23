import { escapeXml } from '../src/engine/junitWriter';

describe('escapeXml', () => {
  it('escapes XML special characters in attribute values', () => {
    expect(escapeXml('login & <admin> "quoted"')).toBe('login &amp; &lt;admin&gt; &quot;quoted&quot;');
  });

  it('escapes apostrophes and ampersands without double escaping', () => {
    expect(escapeXml("A&B's")).toBe('A&amp;B&apos;s');
  });
});
