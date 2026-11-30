import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { Sky } from 'three/addons/objects/Sky.js'
import {
  samplePath,
  makePose,
  REFERENCE_ASPECT,
  ORBIT_TARGET,
  START_POSITION,
  END_POSITION,
  PATH_END,
  MOTION_START,
} from './cameraPath.js'

const DEG = Math.PI / 180
// 세로로 긴 화면에서 수평 시야각을 그대로 지키면 수직 시야각이 110°를 넘어 화면이 심하게 왜곡된다.
// 수직 시야각을 이 값으로 제한하고, 조감 구간에서는 그만큼 카메라를 뒤로 물려 캠퍼스 전체가 들어오게 한다.
const MAX_VERTICAL_FOV = 84
// 조감 구도를 세로 화면에 맞출 때 기준 프레임 가로 폭의 이 비율만 확보한다(가장자리의 주변 아파트는 일부 잘려도 됨).
const FIT_COVERAGE = 0.85
const RETURN_SPEED = 1.25 // 운동장으로 돌아갈 때는 조금 빠르게
const BLEND_SECONDS = 1.4 // 사용자가 돌려 놓은 시점에서 경로로 부드럽게 합류하는 시간

const smoothstep = (x) => {
  const t = THREE.MathUtils.clamp(x, 0, 1)
  return t * t * (3 - 2 * t)
}

/**
 * 경로의 수평 시야각을 현재 화면 비율에 맞는 수직 시야각으로 바꾼다.
 * - 4:3보다 넓은 화면: 4:3 기준 프레임의 세로 범위를 유지하고 좌우를 더 보여준다.
 * - 4:3보다 좁은 화면: 수평 시야각을 유지한다(본관·신관이 좌우로 잘리지 않도록). 단, 수직 시야각 상한을 둔다.
 * fitScale 은 상한 때문에 좁아진 수평 범위를 되찾으려면 카메라를 몇 배 물려야 하는지 나타낸다.
 */
export function frameForAspect(hfovDeg, aspect) {
  const tH = Math.tan((hfovDeg * DEG) / 2)
  let tV = aspect >= REFERENCE_ASPECT ? tH / REFERENCE_ASPECT : tH / aspect
  tV = Math.min(tV, Math.tan((MAX_VERTICAL_FOV * DEG) / 2))
  const tHeff = tV * aspect
  return { vfov: (2 * Math.atan(tV)) / DEG, fitScale: Math.max(1, (FIT_COVERAGE * tH) / tHeff) }
}

export class CampusScene {
  constructor(container, { onState, onProgress, onError } = {}) {
    this.container = container
    this.onState = onState || (() => {})
    this.onProgress = onProgress || (() => {})
    this.onError = onError || (() => {})
    this.state = 'loading'
    this.flight = null
    this.pose = makePose()
    this.clock = new THREE.Clock()
    this.reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    this.isCoarse = window.matchMedia?.('(pointer: coarse)').matches ?? false

    this.#initRenderer()
    this.#initScene()
    this.#initControls()
    this.#resize()
    this.#applyPathPose(0)

    this.resizeObserver = new ResizeObserver(() => this.#resize())
    this.resizeObserver.observe(container)
    this.renderer.setAnimationLoop(() => this.#tick())
    this.#loadModel()
  }

  // ---------- setup ----------
  #initRenderer() {
    const r = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' })
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.isCoarse ? 2 : 1.75))
    r.outputColorSpace = THREE.SRGBColorSpace
    r.toneMapping = THREE.ACESFilmicToneMapping
    r.toneMappingExposure = 0.95
    r.shadowMap.enabled = true
    r.shadowMap.type = THREE.PCFSoftShadowMap
    r.domElement.className = 'campus-canvas'
    r.domElement.setAttribute('aria-label', '서울개봉초등학교 3D 캠퍼스 장면')
    r.domElement.setAttribute('role', 'img')
    this.container.appendChild(r.domElement)
    this.renderer = r
  }

  #initScene() {
    const scene = new THREE.Scene()
    this.scene = scene
    this.camera = new THREE.PerspectiveCamera(60, 1, 0.1, 5000)

    // 해: 남서쪽(운동장 뒤쪽 +Z, -X) 상공. 본관 정면이 밝게, 그림자는 북동쪽으로 부드럽게 떨어진다.
    this.sunDir = new THREE.Vector3(-0.45, 0.78, 0.55).normalize()

    // 하늘(흐린 날 서울 하늘에 가깝게 탁도를 높임)
    const sky = new Sky()
    sky.scale.setScalar(4000)
    const u = sky.material.uniforms
    u.turbidity.value = 9
    u.rayleigh.value = 1.1
    u.mieCoefficient.value = 0.006
    u.mieDirectionalG.value = 0.78
    u.sunPosition.value.copy(this.sunDir)
    scene.add(sky)
    this.sky = sky

    // 하늘로 환경광(IBL) 생성 → 재질 색이 고르게 살아나는 부드러운 자연광
    const pmrem = new THREE.PMREMGenerator(this.renderer)
    const envScene = new THREE.Scene()
    const envSky = new Sky()
    envSky.scale.setScalar(1000)
    Object.assign(envSky.material.uniforms.turbidity, { value: 9 })
    envSky.material.uniforms.rayleigh.value = 1.1
    envSky.material.uniforms.mieCoefficient.value = 0.006
    envSky.material.uniforms.mieDirectionalG.value = 0.78
    envSky.material.uniforms.sunPosition.value.copy(this.sunDir)
    envScene.add(envSky)
    const envRT = pmrem.fromScene(envScene, 0.04)
    scene.environment = envRT.texture
    scene.environmentIntensity = 0.4
    pmrem.dispose()

    const hemi = new THREE.HemisphereLight(0xe4ecf2, 0x8c8068, 0.35)
    scene.add(hemi)

    const sun = new THREE.DirectionalLight(0xffe9cc, 2.9)
    sun.castShadow = true
    const size = this.isCoarse ? 2048 : 4096
    sun.shadow.mapSize.set(size, size)
    sun.shadow.bias = -0.0004
    sun.shadow.normalBias = 0.04
    sun.shadow.radius = 3
    scene.add(sun)
    scene.add(sun.target)
    this.sun = sun

    // 모델 바깥 지면: 지평선까지 이어지도록 넓게 깔고 안개로 하늘과 섞는다.
    this.hazeColor = new THREE.Color(0xc9ced0)
    scene.fog = new THREE.Fog(this.hazeColor, 450, 2600)
  }

  #initControls() {
    const c = new OrbitControls(this.camera, this.renderer.domElement)
    c.enabled = false
    c.enableDamping = true
    c.dampingFactor = 0.08
    c.target.copy(ORBIT_TARGET)
    c.minDistance = 18
    c.maxDistance = 420
    c.minPolarAngle = 0.08
    c.maxPolarAngle = 84 * DEG // 지면 아래로 내려가지 않게
    c.screenSpacePanning = false // 이동은 지면과 평행하게
    c.zoomToCursor = !this.isCoarse
    c.rotateSpeed = this.isCoarse ? 0.7 : 0.9
    c.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN }
    c.addEventListener('change', () => this.#clampTarget())
    this.controls = c
  }

  #loadModel() {
    const loader = new GLTFLoader()
    // 기본은 GLB. .glb 를 제공하지 않는 호스팅에서는 <meta name="campus-model"> 로 변환본(glTF JSON) 경로를 지정한다.
    const override = document.querySelector('meta[name="campus-model"]')?.content
    const url = new URL(override || 'models/gaebong-campus.glb', document.baseURI).href
    loader.load(
      url,
      (gltf) => this.#onModel(gltf.scene),
      (e) => {
        if (e.total) this.onProgress(e.loaded / e.total)
      },
      (err) => {
        console.error(err)
        this.onError('3D 모델을 불러오지 못했습니다. 페이지를 새로 고쳐 다시 시도해 주세요.')
      },
    )
  }

  #onModel(root) {
    const maxAniso = this.renderer.capabilities.getMaxAnisotropy()
    root.traverse((o) => {
      if (!o.isMesh) return
      o.geometry.computeBoundingBox()
      const bb = o.geometry.boundingBox
      const height = (bb.max.y - bb.min.y) * Math.abs(o.matrixWorld.elements[5] || 1)
      // 바닥처럼 얇은 면은 그림자를 받기만 하고, 건물·나무·놀이시설은 그림자를 드리운다.
      o.castShadow = height > 0.35
      o.receiveShadow = true
      const mats = Array.isArray(o.material) ? o.material : [o.material]
      for (const m of mats) {
        if (m.map) {
          m.map.anisotropy = maxAniso
          m.map.needsUpdate = true
        }
      }
    })
    this.scene.add(root)
    this.model = root

    const box = new THREE.Box3().setFromObject(root)
    this.modelBox = box
    const center = box.getCenter(new THREE.Vector3())
    const sizeV = box.getSize(new THREE.Vector3())
    const radius = Math.max(sizeV.x, sizeV.z) * 0.5

    // 그림자 카메라: 모델 전체(주변 지면 포함 약 900m)가 아니라 캠퍼스와 맞닿은 블록에 집중해 해상도를 확보
    const s = this.sun.shadow.camera
    const ext = 210
    s.left = -ext
    s.right = ext
    s.top = ext
    s.bottom = -ext
    s.near = 1
    s.far = 1000
    s.updateProjectionMatrix()
    this.sun.target.position.copy(ORBIT_TARGET)
    this.sun.position.copy(ORBIT_TARGET).addScaledVector(this.sunDir, 450)

    // 모델 주변 지면
    const groundMat = new THREE.MeshStandardMaterial({ color: new THREE.Color().setRGB(0.36, 0.355, 0.31, THREE.LinearSRGBColorSpace), roughness: 0.95 })
    const ground = new THREE.Mesh(new THREE.CircleGeometry(6000, 64), groundMat)
    ground.rotation.x = -Math.PI / 2
    ground.position.set(center.x, box.min.y - 0.08, center.z)
    ground.receiveShadow = true
    this.scene.add(ground)

    // 조감 이동 범위 제한(대략 캠퍼스와 주변 블록)
    this.panLimit = {
      minX: box.min.x - 20,
      maxX: box.max.x + 20,
      minZ: box.min.z - 20,
      maxZ: box.max.z + 20,
    }
    this.controls.maxDistance = Math.max(420, radius * 3)

    this.#setState('ground')
  }

  // ---------- 카메라 ----------
  #heightWeight(pathPosition) {
    return smoothstep((pathPosition.y - START_POSITION.y) / (END_POSITION.y - START_POSITION.y))
  }

  /** 경로 시간 t 의 자세를 현재 화면 비율로 계산해 out(position, quaternion, vfov)에 넣는다. */
  #framedPathPose(t, out) {
    samplePath(t, this.pose)
    const { vfov, fitScale } = frameForAspect(this.pose.hfov, this.aspect)
    const dolly = 1 + (fitScale - 1) * this.#heightWeight(this.pose.position)
    out.position.copy(this.pose.position)
    if (dolly > 1) out.position.sub(ORBIT_TARGET).multiplyScalar(dolly).add(ORBIT_TARGET)
    out.quaternion.copy(this.pose.quaternion)
    out.vfov = vfov
    return out
  }

  #applyPose(p) {
    this.camera.position.copy(p.position)
    this.camera.quaternion.copy(p.quaternion)
    this.camera.fov = p.vfov
    this.#updateNear()
    this.camera.updateProjectionMatrix()
  }

  #applyPathPose(t) {
    this.#applyPose(this.#framedPathPose(t, { position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), vfov: 60 }))
  }

  #updateNear() {
    // 눈높이에서는 가까운 면, 조감에서는 깊이 정밀도를 우선
    const h = Math.max(this.camera.position.y, 1)
    this.camera.near = THREE.MathUtils.clamp(h * 0.004, 0.05, 1.2)
  }

  #clampTarget() {
    if (!this.panLimit) return
    const t = this.controls.target
    const l = this.panLimit
    const before = t.clone()
    t.x = THREE.MathUtils.clamp(t.x, l.minX, l.maxX)
    t.z = THREE.MathUtils.clamp(t.z, l.minZ, l.maxZ)
    t.y = THREE.MathUtils.clamp(t.y, 0, 30)
    if (!before.equals(t)) this.camera.position.add(t.clone().sub(before))
  }

  #startFlight(direction) {
    const from = {
      position: this.camera.position.clone(),
      quaternion: this.camera.quaternion.clone(),
      vfov: this.camera.fov,
    }
    const speed = (direction > 0 ? 1 : RETURN_SPEED) * (this.reducedMotion ? 3 : 1)
    this.flight = { direction, elapsed: 0, speed, from, duration: (PATH_END - MOTION_START) / speed }
    this.controls.enabled = false
    this.#setState(direction > 0 ? 'ascending' : 'descending')
  }

  #updateFlight(dt) {
    const f = this.flight
    f.elapsed = Math.min(f.elapsed + dt, f.duration)
    const pathT = f.direction > 0 ? MOTION_START + f.elapsed * f.speed : PATH_END - f.elapsed * f.speed
    const target = this.#framedPathPose(pathT, { position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), vfov: 60 })

    // 출발 시점이 경로와 다르면(사용자가 돌려 놓은 경우) 처음 잠깐 동안 경로로 합류
    const w = smoothstep(f.elapsed / Math.min(BLEND_SECONDS, f.duration))
    target.position.lerpVectors(f.from.position, target.position, w)
    target.quaternion.slerpQuaternions(f.from.quaternion, target.quaternion, w)
    target.vfov = THREE.MathUtils.lerp(f.from.vfov, target.vfov, w)
    this.#applyPose(target)

    if (f.elapsed >= f.duration) {
      this.flight = null
      if (f.direction > 0) {
        this.controls.target.copy(ORBIT_TARGET)
        this.controls.enabled = true
        this.controls.update()
        this.#setState('aerial')
      } else {
        this.#applyPathPose(0)
        this.#setState('ground')
      }
    }
  }

  // ---------- 공개 API ----------
  showOverview() {
    if (this.state === 'ground') this.#startFlight(1)
  }

  returnToPlayground() {
    if (this.state === 'aerial') this.#startFlight(-1)
  }

  /** 조감 상태에서 처음 도착한 구도로 되돌린다. */
  resetAerialView() {
    if (this.state !== 'aerial') return
    this.#applyPathPose(PATH_END)
    this.controls.target.copy(ORBIT_TARGET)
    this.controls.update()
  }

  /** 확인·테스트용: 비행 없이 바로 해당 상태로 이동 */
  jumpTo(state) {
    this.flight = null
    if (state === 'aerial') {
      this.#applyPathPose(PATH_END)
      this.controls.target.copy(ORBIT_TARGET)
      this.controls.enabled = true
      this.controls.update()
      this.#setState('aerial')
    } else {
      this.controls.enabled = false
      this.#applyPathPose(0)
      this.#setState('ground')
    }
  }

  debugInfo() {
    return {
      state: this.state,
      aspect: this.aspect,
      fov: this.camera.fov,
      position: this.camera.position.toArray().map((v) => +v.toFixed(2)),
      target: this.controls.target.toArray().map((v) => +v.toFixed(2)),
      modelBox: this.modelBox && { min: this.modelBox.min.toArray(), max: this.modelBox.max.toArray() },
    }
  }

  dispose() {
    this.renderer.setAnimationLoop(null)
    this.resizeObserver.disconnect()
    this.controls.dispose()
    this.scene.traverse((o) => {
      if (o.geometry) o.geometry.dispose()
      const mats = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : []
      for (const m of mats) {
        for (const v of Object.values(m)) if (v && v.isTexture) v.dispose()
        m.dispose()
      }
    })
    this.scene.environment?.dispose()
    this.renderer.dispose()
    this.renderer.domElement.remove()
  }

  // ---------- 내부 ----------
  #setState(s) {
    this.state = s
    this.onState(s)
  }

  #resize() {
    const w = Math.max(1, this.container.clientWidth)
    const h = Math.max(1, this.container.clientHeight)
    this.aspect = w / h
    this.renderer.setSize(w, h, false)
    this.camera.aspect = this.aspect
    if (this.state === 'ground' || this.state === 'loading') {
      this.#applyPathPose(0)
    } else if (this.state === 'aerial') {
      this.camera.fov = frameForAspect(samplePath(PATH_END, this.pose).hfov, this.aspect).vfov
    }
    this.camera.updateProjectionMatrix()
  }

  #tick() {
    const dt = Math.min(this.clock.getDelta(), 0.1)
    if (this.flight) this.#updateFlight(dt)
    else if (this.state === 'aerial') {
      this.controls.update()
      this.#updateNear()
      this.camera.updateProjectionMatrix()
    }
    this.renderer.render(this.scene, this.camera)
  }
}
