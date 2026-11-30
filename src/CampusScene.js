import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { Sky } from 'three/addons/objects/Sky.js'
import { samplePath, makePose, REFERENCE_ASPECT, ORBIT_TARGET, PATH_END } from './cameraPath.js'

const DEG = Math.PI / 180
const TAU = Math.PI * 2
// 세로로 긴 화면에서 수평 시야각을 그대로 지키면 수직 시야각이 110°를 넘어 화면이 심하게 왜곡된다.
// 수직 시야각을 이 값으로 제한하고, 조감에서는 그만큼 카메라를 뒤로 물려 캠퍼스 전체가 들어오게 한다.
const MAX_VERTICAL_FOV = 84
// 조감 구도를 세로 화면에 맞출 때 기준 프레임 가로 폭의 이 비율만 확보한다(가장자리의 주변 아파트는 일부 잘려도 됨).
const FIT_COVERAGE = 0.85

// 비행 시간(초)
const ASCEND_SECONDS = 4.6
const DESCEND_SECONDS = 4.0

// 조감 조작 범위
const MIN_POLAR = 8 * DEG // 거의 수직으로 내려다보기
const MAX_POLAR = 72 * DEG // 너무 눕혀서 주변 아파트에 가리지 않게
const MIN_CAMERA_HEIGHT = 22 // 신관(16m)·본관(18m) 지붕보다 위
const MIN_DISTANCE = 45

// 운동장 눈높이 둘러보기
const EYE_HEIGHT = 1.62
const MIN_PITCH = -35 * DEG
const MAX_PITCH = 40 * DEG
const MIN_GROUND_HFOV = 28 // 확대 한계(망원)
const MAX_GROUND_HFOV = 80
// 두 번 눌러 걸어갈 수 있는 범위: 운동장 왼쪽 낮은 건물(x≈-31)과 신관(x≈31) 사이, 본관 앞(z≈1)부터 운동장 남쪽 끝까지
const WALK_AREA = { minX: -28, maxX: 28, minZ: 5, maxZ: 92 }
const DOUBLE_TAP_MS = 400
// 키보드 이동 속도
const WALK_SPEED = 7 // m/s (Shift: 두 배)
const KEY_TURN_SPEED = 75 * DEG // 초당
const KEY_ORBIT_SPEED = 60 * DEG
const KEY_TILT_SPEED = 35 * DEG
const AUTO_ROTATE_SPEED = 9 * DEG // 초당 회전(약 40초에 한 바퀴)
const DAMPING = 9 // 클수록 입력에 빨리 따라감

const clamp = THREE.MathUtils.clamp
const lerp = THREE.MathUtils.lerp
// 부드럽게 출발·도착하되 중간에 급가속하지 않는 곡선(사인)
const easeInOut = (x) => 0.5 - 0.5 * Math.cos(Math.PI * clamp(x, 0, 1))
const wrapAngle = (a) => a - TAU * Math.round(a / TAU)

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

/** 카메라 자세를 '주시점 + 구면좌표(방위각·천정각·거리) + 수평 시야각'으로 표현한다. */
function makeView(target, offset, hfov) {
  const s = new THREE.Spherical().setFromVector3(offset)
  return { target: target.clone(), az: s.theta, polar: s.phi, dist: s.radius, hfov }
}

function copyView(v) {
  return { target: v.target.clone(), az: v.az, polar: v.polar, dist: v.dist, hfov: v.hfov }
}

export class CampusScene {
  constructor(container, { onState, onProgress, onError, onAutoRotate } = {}) {
    this.container = container
    this.onState = onState || (() => {})
    this.onProgress = onProgress || (() => {})
    this.onError = onError || (() => {})
    this.onAutoRotate = onAutoRotate || (() => {})
    this.state = 'loading'
    this.flight = null
    this.autoRotate = false
    this.clock = new THREE.Clock()
    this.reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    this.isCoarse = window.matchMedia?.('(pointer: coarse)').matches ?? false

    this.#initViews()
    this.#initRenderer()
    this.#initScene()
    this.#initInput()
    this.#resize()

    this.resizeObserver = new ResizeObserver(() => this.#resize())
    this.resizeObserver.observe(container)
    this.renderer.setAnimationLoop(() => this.#tick())
    this.#loadModel()
  }

  // ---------- 기준 시점 ----------
  #initViews() {
    // 첫 화면: camera-path.json 의 첫 프레임 그대로. 바라보는 방향 64m 앞(본관 정면)을 주시점으로 삼는다.
    const p0 = samplePath(0, makePose())
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(p0.quaternion)
    const groundTarget = p0.position.clone().addScaledVector(forward, 64)
    this.groundView = makeView(groundTarget, p0.position.clone().sub(groundTarget), p0.hfov)

    // 조감: camera-path.json 의 마지막 프레임. 이 프레임은 orbitTargetAfterFlight 를 정확히 바라본다.
    const p1 = samplePath(PATH_END, makePose())
    this.aerialBase = makeView(ORBIT_TARGET, p1.position.clone().sub(ORBIT_TARGET), p1.hfov)
    this.homeView = copyView(this.aerialBase)

    this.view = copyView(this.groundView) // 현재
    this.lookHome = this.#viewToLook(this.groundView)
    this.look = this.#copyLook(this.lookHome) // 눈높이 현재
    this.lookGoal = this.#copyLook(this.lookHome) // 눈높이 목표
    this.goal = copyView(this.groundView) // 조감 조작 목표(감쇠해서 따라감)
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
    r.domElement.setAttribute('aria-label', '서울개봉초등학교 3D 캠퍼스 장면. 운동장에서는 방향키로 걷고 돌아보며, 조감에서는 방향키로 학교를 돌린다. +, - 로 확대·축소')
    r.domElement.setAttribute('role', 'img')
    r.domElement.tabIndex = 0
    this.container.appendChild(r.domElement)
    this.renderer = r
  }

  #initScene() {
    const scene = new THREE.Scene()
    this.scene = scene
    this.camera = new THREE.PerspectiveCamera(60, 1, 0.1, 5000)

    // 해: 남서쪽(운동장 뒤쪽 +Z, -X) 상공. 본관 정면이 밝게, 그림자는 북동쪽으로 부드럽게 떨어진다.
    this.sunDir = new THREE.Vector3(-0.45, 0.78, 0.55).normalize()

    const makeSky = (scale) => {
      const sky = new Sky()
      sky.scale.setScalar(scale)
      const u = sky.material.uniforms
      u.turbidity.value = 9 // 흐린 날 서울 하늘에 가깝게 탁도를 높임
      u.rayleigh.value = 1.1
      u.mieCoefficient.value = 0.006
      u.mieDirectionalG.value = 0.78
      u.sunPosition.value.copy(this.sunDir)
      return sky
    }
    scene.add(makeSky(4000))

    // 하늘로 환경광(IBL) 생성 → 재질 색이 고르게 살아나는 부드러운 자연광
    const pmrem = new THREE.PMREMGenerator(this.renderer)
    const envScene = new THREE.Scene()
    envScene.add(makeSky(1000))
    scene.environment = pmrem.fromScene(envScene, 0.04).texture
    scene.environmentIntensity = 0.4
    pmrem.dispose()

    scene.add(new THREE.HemisphereLight(0xe4ecf2, 0x8c8068, 0.35))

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

    // 모델 바깥 지면은 안개로 하늘과 섞는다.
    scene.fog = new THREE.Fog(0xc9ced0, 450, 2600)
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
      // 바닥처럼 얇은 면은 그림자를 받기만 하고, 건물·나무·놀이시설은 그림자를 드리운다.
      o.castShadow = bb.max.y - bb.min.y > 0.35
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
    const groundMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color().setRGB(0.36, 0.355, 0.31, THREE.LinearSRGBColorSpace),
      roughness: 0.95,
    })
    const ground = new THREE.Mesh(new THREE.CircleGeometry(6000, 64), groundMat)
    ground.rotation.x = -Math.PI / 2
    ground.position.set(center.x, box.min.y - 0.08, center.z)
    ground.receiveShadow = true
    this.scene.add(ground)

    this.#setState('ground')
  }

  // ---------- 입력(조감에서만) ----------
  #initInput() {
    const el = this.renderer.domElement
    this.pointers = new Map()
    this.pinch = null

    this.lastTap = { t: 0, x: 0, y: 0 }
    el.addEventListener('pointerdown', (e) => {
      if (!this.#interactive()) return
      el.focus({ preventScroll: true })
      // 두 번 누르기: 조감에서는 가까이, 눈높이에서는 그 자리로 걸어가기
      const now = performance.now()
      const isDouble = now - this.lastTap.t < DOUBLE_TAP_MS && Math.hypot(e.clientX - this.lastTap.x, e.clientY - this.lastTap.y) < 30
      this.lastTap = isDouble ? { t: 0, x: 0, y: 0 } : { t: now, x: e.clientX, y: e.clientY }
      if (isDouble && this.pointers.size === 0) {
        if (this.state === 'aerial') this.zoomBy(0.7)
        else this.#walkTo(e.clientX, e.clientY)
      }
      try {
        el.setPointerCapture(e.pointerId)
      } catch {
        // 합성 이벤트 등 캡처할 수 없는 포인터는 그냥 진행
      }
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
      this.setAutoRotate(false)
      if (this.pointers.size === 2) this.pinch = { span: this.#span(), dist: this.goal.dist, hfov: this.lookGoal.hfov }
    })
    el.addEventListener('pointermove', (e) => {
      const prev = this.pointers.get(e.pointerId)
      if (!prev || !this.#interactive()) return
      const dx = e.clientX - prev.x
      const dy = e.clientY - prev.y
      prev.x = e.clientX
      prev.y = e.clientY
      const w = Math.max(el.clientWidth, 1)
      const h = Math.max(el.clientHeight, 1)
      if (this.pointers.size === 1 && this.state === 'aerial') {
        // 화면 가로 폭만큼 끌면 약 200° 회전. 끄는 방향으로 학교가 돌아간다.
        this.goal.az -= (dx / w) * Math.PI * 1.1
        this.goal.polar -= (dy / h) * Math.PI * 0.5
      } else if (this.pointers.size === 1) {
        // 눈높이: 끄는 방향으로 풍경을 잡아당기듯 고개를 돌린다(시야각에 비례해 확대 중에는 천천히).
        const k = (this.look.hfov * DEG) / w
        this.lookGoal.yaw += dx * k
        this.lookGoal.pitch += dy * k
      } else if (this.pointers.size === 2 && this.pinch) {
        const span = this.#span()
        if (span <= 0) return
        if (this.state === 'aerial') this.goal.dist = (this.pinch.dist * this.pinch.span) / span
        else this.lookGoal.hfov = (this.pinch.hfov * this.pinch.span) / span
      }
    })
    const release = (e) => {
      this.pointers.delete(e.pointerId)
      if (this.pointers.size < 2) this.pinch = null
    }
    el.addEventListener('pointerup', release)
    el.addEventListener('pointercancel', release)
    el.addEventListener('lostpointercapture', release)

    el.addEventListener(
      'wheel',
      (e) => {
        if (!this.#interactive()) return
        e.preventDefault()
        const dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY
        this.zoomBy(Math.exp(clamp(dy, -200, 200) * 0.0014))
        this.setAutoRotate(false)
      },
      { passive: false },
    )
    // 키보드: 누르고 있는 동안 계속 움직인다. 화면 어디에 초점이 있어도 동작(입력칸 제외).
    this.keys = new Set()
    const KEYS = {
      ArrowUp: 'fwd', KeyW: 'fwd',
      ArrowDown: 'back', KeyS: 'back',
      ArrowLeft: 'left', ArrowRight: 'right',
      KeyA: 'strafeL', KeyD: 'strafeR',
    }
    this.onKeyDown = (e) => {
      if (e.target?.closest?.('input, textarea, select, [contenteditable="true"]')) return
      if (e.altKey || e.ctrlKey || e.metaKey) return
      if (!this.#interactive()) return
      const k = KEYS[e.code]
      if (k) {
        e.preventDefault() // 방향키로 페이지가 스크롤되지 않게
        this.keys.add(k)
        this.shiftHeld = e.shiftKey
        this.setAutoRotate(false)
        return
      }
      const zoom = { '+': 0.8, '=': 0.8, '-': 1.25, _: 1.25 }[e.key]
      if (zoom) {
        e.preventDefault()
        this.zoomBy(zoom)
      }
    }
    this.onKeyUp = (e) => {
      const k = KEYS[e.code]
      if (k) this.keys.delete(k)
      this.shiftHeld = e.shiftKey
    }
    this.onBlur = () => this.keys.clear()
    window.addEventListener('keydown', this.onKeyDown)
    window.addEventListener('keyup', this.onKeyUp)
    window.addEventListener('blur', this.onBlur)
  }

  /** 누르고 있는 키에 따라 이번 프레임의 이동을 적용한다 */
  #applyKeys(dt) {
    const k = this.keys
    if (!k.size) return
    const axis = (a, b) => (k.has(a) ? 1 : 0) - (k.has(b) ? 1 : 0)
    if (this.state === 'ground') {
      // ←/→ 고개 돌리기, ↑/↓·W/S 앞뒤로 걷기, A/D 옆걸음. Shift 를 누르면 두 배 빠르게.
      this.lookGoal.yaw += axis('left', 'right') * KEY_TURN_SPEED * dt
      const yaw = this.look.yaw
      const fwd = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw))
      const right = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw))
      const move = fwd.multiplyScalar(axis('fwd', 'back')).addScaledVector(right, axis('strafeR', 'strafeL'))
      if (move.lengthSq() > 0) {
        move.setLength(WALK_SPEED * (this.shiftHeld ? 2 : 1) * dt)
        const p = this.lookGoal.pos.add(move)
        p.x = clamp(p.x, WALK_AREA.minX, WALK_AREA.maxX)
        p.z = clamp(p.z, WALK_AREA.minZ, WALK_AREA.maxZ)
        this.look.pos.copy(p) // 키로 걸을 때는 지연 없이 바로
      }
    } else if (this.state === 'aerial') {
      // ←/→·A/D 학교 돌리기, ↑/↓·W/S 기울이기
      this.goal.az += (axis('right', 'left') + axis('strafeR', 'strafeL')) * KEY_ORBIT_SPEED * dt
      this.goal.polar -= axis('fwd', 'back') * KEY_TILT_SPEED * dt
    }
  }

  #interactive() {
    return !this.flight && (this.state === 'aerial' || this.state === 'ground')
  }

  // ---------- 눈높이 둘러보기 ----------
  #viewToLook(v) {
    const offset = new THREE.Vector3().setFromSphericalCoords(v.dist, v.polar, v.az)
    const pos = v.target.clone().add(offset)
    const f = offset.clone().negate().normalize()
    return { pos, yaw: Math.atan2(-f.x, -f.z), pitch: Math.asin(f.y), hfov: v.hfov }
  }

  #copyLook(l) {
    return { pos: l.pos.clone(), yaw: l.yaw, pitch: l.pitch, hfov: l.hfov }
  }

  #lookForward(l) {
    const c = Math.cos(l.pitch)
    return new THREE.Vector3(-Math.sin(l.yaw) * c, Math.sin(l.pitch), -Math.cos(l.yaw) * c)
  }

  /** 눈높이 상태를 비행용 시점(주시점 64m 앞)으로 바꾼다 */
  #lookToView(l) {
    const target = l.pos.clone().addScaledVector(this.#lookForward(l), 64)
    return makeView(target, l.pos.clone().sub(target), l.hfov)
  }

  #applyLook(l) {
    this.camera.position.copy(l.pos)
    this.camera.up.set(0, 1, 0)
    this.camera.lookAt(l.pos.clone().add(this.#lookForward(l)))
    this.camera.fov = frameForAspect(l.hfov, this.aspect).vfov
    this.camera.near = 0.05
    this.camera.updateProjectionMatrix()
  }

  #walkTo(clientX, clientY) {
    const rect = this.renderer.domElement.getBoundingClientRect()
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1)
    const ray = new THREE.Raycaster()
    ray.setFromCamera(ndc, this.camera)
    const hit = ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3())
    if (!hit) return
    // 너무 먼 곳을 누르면 그 방향으로 최대 40m만
    const step = hit.sub(this.look.pos).setY(0)
    if (step.length() > 40) step.setLength(40)
    const dest = this.lookGoal.pos.clone().add(step)
    dest.x = clamp(dest.x, WALK_AREA.minX, WALK_AREA.maxX)
    dest.z = clamp(dest.z, WALK_AREA.minZ, WALK_AREA.maxZ)
    dest.y = EYE_HEIGHT
    this.lookGoal.pos.copy(dest)
    this.onWalk?.()
  }

  #clampLook() {
    const g = this.lookGoal
    g.pitch = clamp(g.pitch, MIN_PITCH, MAX_PITCH)
    g.hfov = clamp(g.hfov, MIN_GROUND_HFOV, MAX_GROUND_HFOV)
  }

  #span() {
    const [a, b] = [...this.pointers.values()]
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0
  }

  #maxDistance() {
    return this.homeView.dist * 1.9
  }

  #clampGoal() {
    const g = this.goal
    g.dist = clamp(g.dist, MIN_DISTANCE, this.#maxDistance())
    // 가까이 갈수록 덜 눕혀서 카메라가 건물 지붕 아래로 내려가지 않게
    const maxPolar = Math.min(MAX_POLAR, Math.acos(clamp(MIN_CAMERA_HEIGHT / g.dist, 0, 1)))
    g.polar = clamp(g.polar, MIN_POLAR, maxPolar)
  }

  // ---------- 카메라 적용 ----------
  #applyView(v) {
    const offset = new THREE.Vector3().setFromSphericalCoords(v.dist, v.polar, v.az)
    this.camera.position.copy(v.target).add(offset)
    this.camera.up.set(0, 1, 0)
    this.camera.lookAt(v.target)
    this.camera.fov = frameForAspect(v.hfov, this.aspect).vfov
    const h = Math.max(this.camera.position.y, 1)
    this.camera.near = clamp(h * 0.004, 0.05, 1.2) // 눈높이에서는 가까운 면, 조감에서는 깊이 정밀도 우선
    this.camera.updateProjectionMatrix()
  }

  /** 두 시점 사이를 구면좌표로 보간: 항상 학교를 바라본 채 호를 그리며 오르내린다. */
  #blendViews(a, b, s, out) {
    out.target.lerpVectors(a.target, b.target, s)
    out.az = a.az + wrapAngle(b.az - a.az) * s
    out.polar = lerp(a.polar, b.polar, s)
    out.dist = Math.exp(lerp(Math.log(a.dist), Math.log(b.dist), s)) // 거리 변화를 일정한 체감 속도로
    out.hfov = lerp(a.hfov, b.hfov, s)
    return out
  }

  #startFlight(segments, endState) {
    this.setAutoRotate(false)
    this.keys.clear()
    this.pointers.clear()
    this.pinch = null
    const speed = this.reducedMotion ? 4 : 1
    this.flight = {
      segments: segments.map((sg) => ({ ...sg, duration: sg.duration / speed, warp: this.#altitudeWarp(sg.from, sg.to) })),
      index: 0,
      elapsed: 0,
      endState,
    }
  }

  /**
   * 높이가 크게 바뀌는 구간은 '높이의 로그'가 고르게 변하도록 진행률을 다시 매긴다.
   * 그냥 보간하면 지면 근처에서는 거의 안 오르다가 중간에 확 솟고, 끝에서는 한참 제자리처럼 보인다.
   */
  #altitudeWarp(a, b) {
    const N = 64
    const tmp = copyView(a)
    const logs = []
    for (let i = 0; i <= N; i++) {
      this.#blendViews(a, b, i / N, tmp)
      const y = tmp.target.y + tmp.dist * Math.cos(tmp.polar)
      logs.push(Math.log(Math.max(y, 0) + 6)) // +6: 눈높이 근처의 작은 높이 변화가 과하게 시간을 먹지 않게
    }
    const lo = logs[0]
    const hi = logs[N]
    if (Math.abs(hi - lo) < Math.log(1.5)) return null
    // 높이 증가가 단조라는 가정 아래 정규화 진행률 → 보간 계수 표
    const norm = logs.map((v) => clamp((v - lo) / (hi - lo), 0, 1))
    for (let i = 1; i <= N; i++) norm[i] = Math.max(norm[i], norm[i - 1])
    return (u) => {
      let i = 1
      while (i < N && norm[i] < u) i++
      const span = norm[i] - norm[i - 1]
      const k = span > 1e-6 ? (u - norm[i - 1]) / span : 0
      return (i - 1 + clamp(k, 0, 1)) / N
    }
  }

  #updateFlight(dt) {
    const f = this.flight
    const seg = f.segments[f.index]
    f.elapsed = Math.min(f.elapsed + dt, seg.duration)
    const u = easeInOut(f.elapsed / seg.duration)
    this.#blendViews(seg.from, seg.to, seg.warp ? seg.warp(u) : u, this.view)
    this.#applyView(this.view)
    if (f.elapsed < seg.duration) return
    f.index += 1
    f.elapsed = 0
    if (f.index < f.segments.length) return
    this.flight = null
    if (f.endState === 'aerial') {
      this.view = copyView(this.homeView)
      this.goal = copyView(this.homeView)
    } else {
      this.view = copyView(this.groundView)
      this.look = this.#copyLook(this.lookHome)
      this.lookGoal = this.#copyLook(this.lookHome)
    }
    this.#applyView(this.view)
    this.#setState(f.endState)
  }

  // ---------- 공개 API ----------
  showOverview() {
    if (this.state !== 'ground') return
    this.#setState('ascending')
    const from = this.#lookToView(this.look)
    const to = copyView(this.homeView)
    to.az = from.az + wrapAngle(to.az - from.az)
    // 둘러보다가 많이 돌아섰거나 걸어갔으면 조금 더 여유 있게
    const extra = clamp(Math.abs(to.az - from.az) / Math.PI + this.look.pos.distanceTo(this.lookHome.pos) / 80, 0, 1.2)
    this.#startFlight([{ from, to, duration: ASCEND_SECONDS + extra }], 'aerial')
  }

  returnToPlayground() {
    if (this.state !== 'aerial') return
    this.#setState('descending')
    const from = copyView(this.view)
    const home = copyView(this.homeView)
    home.az = from.az + wrapAngle(home.az - from.az)
    const segments = []
    // 돌려 놓은 시점이면 먼저 하늘에서 첫 조감 방향으로 돌아온 뒤 내려간다(건물을 뚫고 지나가지 않게).
    const turn = Math.abs(home.az - from.az) + Math.abs(home.polar - from.polar) + Math.abs(Math.log(home.dist / from.dist))
    if (turn > 0.05) segments.push({ from, to: home, duration: clamp(0.5 + turn * 0.6, 0.6, 2.0) })
    segments.push({ from: home, to: copyView(this.groundView), duration: DESCEND_SECONDS })
    this.#startFlight(segments, 'ground')
  }

  /** 처음 구도(조감) 또는 처음 자리(눈높이)로 부드럽게 되돌린다. */
  resetView() {
    if (this.state === 'ground') {
      this.lookGoal = this.#copyLook(this.lookHome)
      this.lookGoal.yaw = this.look.yaw + wrapAngle(this.lookHome.yaw - this.look.yaw)
      return
    }
    if (this.state !== 'aerial') return
    this.setAutoRotate(false)
    this.goal = copyView(this.homeView)
    this.goal.az = this.view.az + wrapAngle(this.homeView.az - this.view.az)
  }

  /** 양수면 오른쪽으로 돌린다 */
  rotateBy(deg) {
    if (this.state === 'aerial') this.goal.az += deg * DEG
    else if (this.state === 'ground') this.lookGoal.yaw -= deg * DEG
  }

  /** 1보다 작으면 확대 */
  zoomBy(factor) {
    if (this.state === 'aerial') this.goal.dist *= factor
    else if (this.state === 'ground') this.lookGoal.hfov *= factor
  }

  setAutoRotate(on) {
    const next = on && this.state === 'aerial'
    if (next === this.autoRotate) return
    this.autoRotate = next
    this.onAutoRotate(next)
  }

  /** 확인·테스트용: 비행 없이 바로 해당 상태로 이동 */
  jumpTo(state) {
    this.flight = null
    if (state === 'aerial') {
      this.view = copyView(this.homeView)
      this.goal = copyView(this.homeView)
      this.#applyView(this.view)
      this.#setState('aerial')
    } else {
      this.view = copyView(this.groundView)
      this.look = this.#copyLook(this.lookHome)
      this.lookGoal = this.#copyLook(this.lookHome)
      this.#applyLook(this.look)
      this.#setState('ground')
    }
  }

  /** 확인용: 오르는 비행의 진행률 s(0~1) 자세로 카메라를 옮긴다 */
  debugFlightAt(s) {
    this.flight = null
    const warp = this.#altitudeWarp(this.groundView, this.homeView)
    this.#applyView(this.#blendViews(this.groundView, this.homeView, warp(easeInOut(s)), copyView(this.groundView)))
  }

  debugInfo() {
    const r = (v) => +v.toFixed(2)
    return {
      state: this.state,
      aspect: r(this.aspect),
      fov: r(this.camera.fov),
      position: this.camera.position.toArray().map(r),
      view: { az: r(this.view.az / DEG), polar: r(this.view.polar / DEG), dist: r(this.view.dist) },
      look: { pos: this.look.pos.toArray().map(r), yaw: r(this.look.yaw / DEG), pitch: r(this.look.pitch / DEG), hfov: r(this.look.hfov) },
      autoRotate: this.autoRotate,
    }
  }

  dispose() {
    this.renderer.setAnimationLoop(null)
    this.resizeObserver.disconnect()
    window.removeEventListener('keydown', this.onKeyDown)
    window.removeEventListener('keyup', this.onKeyUp)
    window.removeEventListener('blur', this.onBlur)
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
    if (s !== 'aerial') this.setAutoRotate(false)
    this.onState(s)
  }

  #resize() {
    const w = Math.max(1, this.container.clientWidth)
    const h = Math.max(1, this.container.clientHeight)
    this.aspect = w / h
    this.renderer.setSize(w, h, false)
    this.camera.aspect = this.aspect
    // 세로 화면에서는 조감 기준 거리를 늘려 캠퍼스 전체가 들어오게 한다.
    const { fitScale } = frameForAspect(this.aerialBase.hfov, this.aspect)
    const prevHome = this.homeView.dist
    this.homeView.dist = this.aerialBase.dist * fitScale
    if (this.state === 'aerial' && prevHome > 0) {
      const k = this.homeView.dist / prevHome
      this.view.dist *= k
      this.goal.dist *= k
    }
    if (this.flight) return
    if (this.state === 'ground' || this.state === 'loading') this.#applyLook(this.look)
    else this.#applyView(this.view)
  }

  #tick() {
    const dt = Math.min(this.clock.getDelta(), 0.1)
    if (this.flight) {
      this.#updateFlight(dt)
    } else if (this.state === 'aerial') {
      this.#applyKeys(dt)
      if (this.autoRotate) this.goal.az += AUTO_ROTATE_SPEED * dt
      this.#clampGoal()
      const a = 1 - Math.exp(-DAMPING * dt)
      const v = this.view
      v.az += (this.goal.az - v.az) * a
      v.polar += (this.goal.polar - v.polar) * a
      v.dist += (this.goal.dist - v.dist) * a
      this.#applyView(v)
    } else if (this.state === 'ground') {
      this.#applyKeys(dt)
      this.#clampLook()
      const l = this.look
      const g = this.lookGoal
      const a = 1 - Math.exp(-DAMPING * dt)
      l.yaw += (g.yaw - l.yaw) * a
      l.pitch += (g.pitch - l.pitch) * a
      l.hfov += (g.hfov - l.hfov) * a
      l.pos.lerp(g.pos, 1 - Math.exp(-2.6 * dt)) // 걷기는 천천히
      this.#applyLook(l)
    }
    this.renderer.render(this.scene, this.camera)
  }
}
