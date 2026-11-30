// dist/ 빌드 결과를 claude.ai 아티팩트로 올릴 수 있는 형태(artifact-build/)로 정리한다.
// 페이지 본문은 CSS를 인라인하고, JS 번들과 GLB 모델은 상대 경로 파일로 함께 올린다.
import { readFileSync, writeFileSync, mkdirSync, readdirSync, copyFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'

const dist = 'dist'
const out = 'artifact-build'
rmSync(out, { recursive: true, force: true })
mkdirSync(join(out, 'assets'), { recursive: true })
mkdirSync(join(out, 'models'), { recursive: true })

const assets = readdirSync(join(dist, 'assets'))
const js = assets.find((f) => f.endsWith('.js'))
const css = assets.filter((f) => f.endsWith('.css')).map((f) => readFileSync(join(dist, 'assets', f), 'utf8')).join('\n')
copyFileSync(join(dist, 'assets', js), join(out, 'assets', js))
// 아티팩트는 .glb 파일을 제공하지 않으므로 glTF JSON + 텍스처 이미지로 변환해 올린다.
execFileSync('python3', ['-I', 'scripts/glb-to-gltf.py', join(dist, 'models', 'gaebong-campus.glb'), join(out, 'models')], { stdio: 'inherit' })

const html = `<title>개봉초 3D 캠퍼스</title>
<meta name="claude:viewport-fit-sides" content="cover">
<meta name="campus-model" content="models/gaebong-campus.gltf.json">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+KR:wght@400;500;600&display=swap">
<style>
${css}
</style>
<div id="root"></div>
<script type="module" src="assets/${js}"></script>
`
writeFileSync(join(out, 'index.html'), html)
const files = { [`assets/${js}`]: join(out, 'assets', js), 'models/gaebong-campus.gltf.json': join(out, 'models', 'gaebong-campus.gltf.json') }
for (const t of readdirSync(join(out, 'models', 'textures'))) files[`models/textures/${t}`] = join(out, 'models', 'textures', t)
writeFileSync(join(out, 'files.json'), JSON.stringify(files, null, 2))
console.log(JSON.stringify(files, null, 2))
