import { Quaternion, Vector3, MathUtils } from 'three'
import pathData from './data/camera-path.json'

// camera-path.json: glTF/Three.js 와 같은 Y-up 좌표. 축 변환을 하지 않는다.
const samples = pathData.samples.map((s) => ({
  time: s.time,
  position: new Vector3(...s.position),
  quaternion: new Quaternion(...s.quaternionXYZW), // x, y, z, w 순서
  hfov: s.horizontalFov,
}))

export const REFERENCE_ASPECT = pathData.framingAspectRatio // 4:3
export const ORBIT_TARGET = new Vector3(...pathData.orbitTargetAfterFlight)
export const START_POSITION = samples[0].position.clone()
export const END_POSITION = samples[samples.length - 1].position.clone()
export const PATH_END = samples[samples.length - 1].time

// 경로 앞부분은 첫 프레임에서 2초간 정지해 있다(렌더용 여유 구간).
// 버튼을 누른 뒤 아무 반응 없이 기다리지 않도록, 실제로 움직이기 시작하는 시점부터 재생한다.
function findMotionStart() {
  const p0 = samples[0].position
  const q0 = samples[0].quaternion
  for (let i = 1; i < samples.length; i++) {
    const moved = samples[i].position.distanceToSquared(p0) > 1e-6 || Math.abs(samples[i].quaternion.dot(q0)) < 0.999999
    if (moved) return samples[i - 1].time
  }
  return 0
}
export const MOTION_START = findMotionStart()

/** time(초)에서 경로 자세를 out 에 채운다. 위치·FOV는 선형, 회전은 구면 선형 보간. 끝 이후에는 끝 자세 유지. */
export function samplePath(time, out) {
  const t = MathUtils.clamp(time, 0, PATH_END)
  let lo = 0
  let hi = samples.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (samples[mid].time <= t) lo = mid
    else hi = mid
  }
  const a = samples[lo]
  const b = samples[hi]
  const span = b.time - a.time
  const k = span > 0 ? MathUtils.clamp((t - a.time) / span, 0, 1) : 0
  out.position.lerpVectors(a.position, b.position, k)
  out.quaternion.slerpQuaternions(a.quaternion, b.quaternion, k)
  out.hfov = MathUtils.lerp(a.hfov, b.hfov, k)
  return out
}

export function makePose() {
  return { position: new Vector3(), quaternion: new Quaternion(), hfov: 60 }
}
