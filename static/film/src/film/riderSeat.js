import * as THREE from 'three';

const _seatFwd = new THREE.Vector3();
const _seatLook = new THREE.Vector3();
const _seatOff = new THREE.Vector3();
// Rider view in plated worlds (#7772034908): yaw the tortoise root to the camera's level heading and translate it so
// the rider seat (rig.seatBaseOffset, measured with the root at the origin) lands on the camera, the same anchor the
// balcony uses (syncToCamera), so the balcony stays bolted on and the head/shell sit in the right periphery.
// Returns false (root untouched) without a rig or when the camera looks straight up/down.
// yawOffset (rad, + = turn the tortoise left about the seat) brings its head from ~47 deg right of the view into the
// right edge of frame at rest, as in the old film (old_lush.jpg, #7773449608); the balcony itself stays square.
export const RIDER_VIEW_YAW = (typeof location !== 'undefined' && new URLSearchParams(location.search).get('balcony') !== 'bracket') ? 0 : (15 * Math.PI) / 180; // head bone at ndc x ~0.87 under both plate cameras
const _yawQ = new THREE.Quaternion();
const _rollQ = new THREE.Quaternion();
const _Y = new THREE.Vector3(0, 1, 0);
export function seatGiantUnderCamera(root, rig, camera, yawOffset = 0, rollRad = 0) {
  if (!root || !rig?.seatBaseOffset || !camera) return false;
  camera.getWorldDirection(_seatFwd);
  _seatFwd.y = 0;
  if (_seatFwd.lengthSq() < 1e-8) return false;
  _seatFwd.normalize();
  _seatLook.copy(rig.lookDir || _seatLook.set(1, 0, 0));
  _seatLook.y = 0;
  if (_seatLook.lengthSq() < 1e-8) _seatLook.set(1, 0, 0);
  _seatLook.normalize();
  root.quaternion.setFromUnitVectors(_seatLook, _seatFwd);
  if (yawOffset) root.quaternion.premultiply(_yawQ.setFromAxisAngle(_Y, yawOffset));
  if (rollRad) root.quaternion.premultiply(_rollQ.setFromAxisAngle(_seatFwd, rollRad));
  _seatOff.copy(rig.seatBaseOffset).applyQuaternion(root.quaternion);
  root.position.copy(camera.position).sub(_seatOff);
  root.updateMatrixWorld(true);
  return true;
}
