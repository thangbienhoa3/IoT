// Regenerate the checked-in font from pinned, OFL-licensed fontsource assets.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const modules = resolve(root, 'tools/kit-console/node_modules');
const fonts = resolve(modules, '@fontsource/noto-sans/files');
const registry = spawnSync('python3', [resolve(root, 'scripts/firmware.py'), 'path', 'kit_console'],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
if (registry.error) throw registry.error;
if (registry.status !== 0) process.exit(registry.status ?? 1);
const kit = registry.stdout.trim();
const result = spawnSync(process.execPath, [resolve(modules, 'lv_font_conv/lv_font_conv.js'),
  '--size','16','--bpp','4','--format','lvgl','--lv-include','lvgl.h',
  '--font',resolve(fonts,'noto-sans-latin-400-normal.woff'),'--range','0x20-0x7e,0xa0-0xff',
  '--font',resolve(fonts,'noto-sans-vietnamese-400-normal.woff'),'--range','0x102-0x103,0x110-0x111,0x128-0x129,0x168-0x169,0x1a0-0x1a1,0x1af-0x1b0,0x1ea0-0x1ef9,0x300-0x303,0x308-0x309,0x323',
  '--lv-font-name','kit_font_vi','--output',resolve(kit,'main/kit_font_vi.c')], {stdio:'inherit',cwd:root});
process.exit(result.status ?? 1);
