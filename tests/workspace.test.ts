import { describe, expect, it } from 'vitest';
import { decodeWorkspace, encodeWorkspace, validateWorkspace, workspaceFromHash } from '../src/workspace/model';
import { EXAMPLES } from '../src/workspace/examples';
import { legacyWorkspace } from './fixtures/workspaceExamples';

describe('portable domain snapshots', () => {
  it('ships six curated ROP examples', () => {
    expect(EXAMPLES.map(({ id, label }) => [id, label])).toEqual([
      ['advent-promo-policy', 'Order Promo Policy'],
      ['review', 'Order Credit Review'],
      ['validation', 'Validation Railway'],
      ['saas-plan-change', 'SaaS Plan Change (3-Way Router)'],
      ['pr-release-gate', 'PR & Release Gate (3-Way Router)'],
      ['partial-refund', 'Partial Refund'],
    ]);
    for (const { workspace } of EXAMPLES) {
      expect(decodeWorkspace(encodeWorkspace(workspace))).toEqual(workspace);
    }
  });
  it('roundtrips selected files in compilation order, unicode context and entry point', () => {
    const original = legacyWorkspace('pricing'); original.question = 'Đơn hàng nào cần kiểm tra? 🧩';
    expect(decodeWorkspace(encodeWorkspace(original))).toEqual(original);
  });
  it('rejects unsupported versions, duplicate names, paths and excessive source', () => {
    const w = legacyWorkspace('pricing');
    expect(() => validateWorkspace({ ...w, version: 2 })).toThrow(/version/);
    expect(() => validateWorkspace({ ...w, files: [w.files[0], { ...w.files[0], name: 'types.fs' }] })).toThrow(/Duplicate/);
    expect(() => validateWorkspace({ ...w, files: [{ name: '../secret.fs', content: '' }] })).toThrow(/filenames/);
    expect(() => validateWorkspace({ ...w, files: [{ name: 'Policy..fs', content: '' }] })).toThrow(/filenames/);
    expect(() => validateWorkspace({ ...w, files: [{ name: 'Big.fs', content: 'x'.repeat(200001) }] })).toThrow(/200 KB/);
  });
  it('fails invalid links rather than silently replacing the shared domain', () => {
    expect(() => workspaceFromHash('#board=not-a-workspace')).toThrow();
    expect(() => workspaceFromHash('#board=' + 'a'.repeat(400_001))).toThrow(/too large/);
    expect(() => workspaceFromHash('#code=' + 'a'.repeat(400_001))).toThrow(/too large/);
    expect(workspaceFromHash('#other')).toBeNull();
  });
  it('preserves older single-file source links', () => {
    const source = 'let café = 1';
    expect(workspaceFromHash('#code=' + btoa(encodeURIComponent(source)))?.files[0].content).toBe(source);
  });
  it('normalizes Windows line endings so compiler and textarea ranges agree', () => {
    const w = legacyWorkspace('pricing'); w.files[0].content = 'module Domain\r\nlet x = 1\r\n';
    expect(validateWorkspace(w).files[0].content).toBe('module Domain\nlet x = 1\n');
  });
  it('preserves ordered entry points independently of the current focus', () => {
    const eShop = legacyWorkspace('eshop-lifecycle');
    expect(eShop.files.map(file => file.name)).toEqual(['OrderTypes.fs', 'OrderLifecycle.fs']);
    expect(eShop.entryPoints).toHaveLength(5);
    const snapshot = { ...eShop, entryPoint: eShop.entryPoints![3] };
    expect(decodeWorkspace(encodeWorkspace(snapshot))).toEqual(snapshot);
    expect(() => validateWorkspace({ ...eShop, entryPoints: ['Page.one', 'Page.one'] })).toThrow(/ordered entry points/);
  });
});
