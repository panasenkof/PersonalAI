import type { NebulaPhase } from "./motion";
import { NEBULA_ENERGY } from "./hybridShader";
import { NEBULA_FILAMENT } from "./phaseFilament";
import { nebulaHomeColors, srgbChannels } from "./tokens";
import type { Variant, ChatAppearance } from "./visualMode";

export type LightProps = {
  width: number;
  height: number;
  phase: NebulaPhase;
  appearance: ChatAppearance;
};
export const BAND = 24;
export const stillSize = 512;
export const appliesOrb = (v: Variant) => v === "orb" || v === "both";
export const appliesEdge = (v: Variant) => v === "edge" || v === "both";
export const orbWidth = (w: number, h: number) =>
  Math.round(Math.min(w * 1.3, h * 1.04, 560));
export const orbAlpha = (p: NebulaPhase, amount: number) =>
  amount *
  {
    idle: 0.26,
    listening: 0.65,
    transcribing: 0.59,
    thinking: 0.65,
    responding: 0.38,
    error: 0.23,
    offline: 0.23,
  }[p];

export const rects = (w: number, h: number) => {
  const b = Math.min(BAND, h / 2, w / 2);
  return [
    [0, 0, w, b],
    [0, h - b, w, b],
    [0, b, b, h - 2 * b],
    [w - b, b, b, h - 2 * b],
  ];
};
export const stillUniforms = {
  uTime: 3.4,
  uLineTime: 0.68,
  uThinking: 0,
  uSize: stillSize,
  uEnergy: NEBULA_ENERGY.idle,
  uOffline: 0,
  uHomeCanvas: 1,
  uBackdrop: srgbChannels(nebulaHomeColors.bg),
  uLineR: 0,
  uLineG: 0,
  uLineB: 0,
  uLineIntensity: 0,
  uLinePulseHz: 0,
  uLineWave: 0,
  uLineAnimate: 0,
};
export function lightSettings(phase: NebulaPhase) {
  const action = { idle: 0, listening: 1, transcribing: 2, thinking: 3, responding: 4, error: 0, offline: 0 }[phase];
  return { action, power: action === 4 ? .93 : action ? 1 : 0 };
}
export function lineTint(phase: NebulaPhase, glow: number) {
  const [uLineR, uLineG, uLineB] = NEBULA_FILAMENT[phase].color;
  return { uLineR, uLineG, uLineB, uLineIntensity: lightSettings(phase).power * glow };
}
// A 4x5 Skia color matrix for the existing orb draw. Keep the exact panel
// background, preserve texture detail and pull highlights toward the phase.
export function phaseGrade(phase: NebulaPhase, base = stillUniforms.uBackdrop, compact = false) {
  const { uLineR, uLineG, uLineB, uLineIntensity } = lineTint(phase, 1);
  if (!uLineIntensity) return null;
  const weights = [0.28, 0.39, 0.33];
  const baseY = weights.reduce((sum, n, i) => sum + n * base[i], 0);
  const ratio = compact ? 0.51 : 0.62;
  const m: number[] = [];
  [uLineR, uLineG, uLineB].forEach((channel, i) => {
    const a = ratio * (0.13 + 1.6 * channel * channel);
    const row = weights.map((n, j) => a * n + (i === j ? 1 - ratio : 0));
    m.push(...row, 0, base[i] * ratio - a * baseY);
  });
  return [...m, 0, 0, 0, 1, 0];
}
// Four narrow strips under the list. All fragments in each draw take the
// same branch. Nothing here opens the mic or models an actual audio level.
export const LIGHT_SKSL = `
uniform float w;
uniform float h;
uniform float time;
uniform float action;
uniform float power;
uniform float amount;
float bump(float u) {
  float v = .5+.5*cos(u);
  return v*v*v;
}
half4 main(float2 p) {
  float2 halfExtent=.5*float2(w,h);
  float2 q=p-halfExtent;
  float2 r=abs(q)-halfExtent+21.;
  float d=21.-length(max(r,float2(0.)))-min(max(r.x,r.y),0.);
  float y=p.y/h;
  float x=q.x/halfExtent.x;
  float T=time*6.2831853;
  float heightA=3.,heightB=6.,widthA=2.;
  float pulse=0.,shine=0.,thread=.5,tone=.5;
  float3 deep,mid,tip;
  if(action<1.5){
    // Listening: pairs of short, mirrored ripples travelling up the rails.
    deep=float3(.015,.23,1.);
    mid=float3(.01,.70,1.);
    tip=float3(.43,1.,1.);
    float a=16.*y + T*1.05 - 1.8*x*x;
    float beat=bump(a);
    float echo=bump(a-2.0);
    float detail=sin(45.*y+T*1.9-3.*x*x);
    heightA=2.8+beat*(3.4+1.5*detail)+.7*detail;
    heightB=4.+(beat+.62*echo)*(6.8+2.35*detail);
    widthA=1.85+1.1*beat;
    pulse=.52+.43*beat+.22*echo;
    thread=.3+.65*beat+.5*echo;
    shine=beat; tone=.42+.47*sin(a-.55);
  }else if(action<2.5){
    // Transcribing: a matched pair of violet scan lines, travelling inward.
    deep=float3(.40,.075,1.);
    mid=float3(.77,.24,1.);
    tip=float3(1.,.62,1.);
    float distance=abs(y-.5)*2.;
    float u=distance*6.2831853+T*.82;
    float beam=bump(u);
    float afterglow=bump(u-1.6);
    heightA=2.6+.8*afterglow;
    heightB=7.6+1.5*beam;
    widthA=2.05+1.2*beam;
    thread=.40+.57*afterglow;
    pulse=.42+.64*beam+.18*afterglow;
    shine=beam; tone=.5+.5*cos(u-.7);
  }else if(action<3.5){
    // Thinking: two green highlights orbit on interwoven, breathing lines.
    deep=float3(.005,.51,.37);
    mid=float3(.015,.91,.39);
    tip=float3(.52,1.,.81);
    float angle=atan(q.y/halfExtent.y,x);
    float sweep=2.*angle-T*.57;
    float curl=sin(5.*angle-T*.35);
    float breathe=.5+.5*cos(T*.37);
    float reach=2.+1.45*breathe;
    heightA=5.5+reach*curl+1.3*sin(sweep);
    heightB=6.2-reach*curl+1.15*cos(sweep);
    float orbit=bump(sweep);
    pulse=.57+.38*orbit+.15*breathe;
    widthA=2.+orbit;
    thread=.72+.23*cos(3.*angle+T*.31);
    tone=.52+.44*sin(sweep-.3);
    shine=orbit;
  }else{
    // Responding: warm broad crests unfurl from the header and fade down.
    deep=float3(1.,.33,.025);
    mid=float3(1.,.68,.04);
    tip=float3(1.,.94,.52);
    float u=T*.58-7.5*y-1.85*x*x;
    float head=bump(u);
    float tail=.5+.5*cos(u-1.05);
    heightA=2.6+.9*sin(u)+1.4*head;
    heightB=3.9+5.5*tail;
    widthA=2.1+1.65*head;
    pulse=(.51+.43*head+.21*tail)*(1.-.19*y);
    thread=.12+.62*tail;
    tone=.58+.41*cos(u+.18);
    shine=head;
  }
  float f=abs(d-heightA),g=abs(d-heightB);
  float core=1.-smoothstep(.15,widthA,f);
  float fine=1.-smoothstep(.0,1.3,g);
  float veil=1.-smoothstep(0.,8.5,f);
  float haze=1.-smoothstep(0.,22.,max(0.,d));
  float strength=smoothstep(-1.,1.,d)*pulse*power;
  float alpha=amount*min(1.,strength*(.94*core+.75*thread*fine+.42*veil+.74*haze*haze));
  float3 c=mix(deep,mid,.29+.65*tone);
  c=mix(c,tip,clamp(.19*core+.66*shine*core+.34*fine*thread,0.,1.));
  return half4(half3(c*alpha),half(alpha));
}
`;
// Budget in physical pixels, independent of screen density.
export const ECHO_PX = 352;
export const ECHO_FPS = 15;
export const EDGE_FPS = 30;
export const echoActive = (p: NebulaPhase) =>
  p === "listening" || p === "transcribing" || p === "thinking";
export const echoUniforms = (t: number) => {
  "worklet";
  return { ...stillUniforms, uTime: stillUniforms.uTime + t * 5 };
};
