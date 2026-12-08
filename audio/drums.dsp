declare name "drums";
import("stdfaust.lib");

smooth = si.smooth(ba.tau2pole(0.006));
run = hslider("run", 0, 0, 1, 1);
pitch(track) = pow(2, (hslider("pitch%track", 0, -2400, 2400, 0.1) : smooth) / 1200);
decay(track) = hslider("decay%track", 0.5, 0, 1, 0.001) : smooth;
tone(track) = hslider("tone%track", 0.5, 0, 1, 0.001) : smooth;
color(track) = hslider("color%track", 0.5, 0, 1, 0.001) : smooth;

voice(track, slot) = model(track, env, f, a, c) * run
with {
  index = track*4+slot;
  strike = hslider("strike%index", 0, 0, 1, 0.001);
  hit = (strike > 0) & (strike' <= 0);
  f = pitch(track);
  a = tone(track);
  c = color(track);
  // The energy decay reacts continuously to Decay; a strike replaces the
  // existing envelope in the reused slot.
  env(seconds) = envelope : si.smooth(ba.tau2pole(0.0006))
  with {
    pole = ba.tau2pole(seconds * pow(5, 2*decay(track)-1) / 5);
    envelope = (*(run * (1-hit) * pole) : +(strike * hit * run)) ~ _;
  };
};

sine(frequency) = os.osc(max(18, min(ma.SR * 0.44, frequency)));
metal(f, c) = (sine(f*2411) + sine(f*3329) + sine(f*4253*(0.95+0.14*c))
             + sine(f*5413) + sine(f*6257*(1+0.27*c)) + sine(f*7519))/6;
bright(freq, a, x) = x : fi.highpass(1, min(ma.SR*0.4, freq * pow(4, a)));
noise(freq, f, a) = bright(freq*f, a, no.noise) : fi.lowpass(1, min(ma.SR*0.44, (3000 + 10000*a)*f));
kick(e, f, a, c) = 0.88*sine(f*(39 + 42*a + (42+105*c)*e(0.06)))*e(0.40)
                       + 0.23*c*noise(550, f, a)*e(0.025);
snare(e, f, a, c) = (0.45+0.42*c)*noise(300, f, a)*e(0.30)
                        + (0.55-0.23*c)*sine(f*(144+95*a))*e(0.16);
clap(e, f, a, c) = noise(480, f, a) * (0.56*e(0.21) + 0.65*roll)
with {
  // Three early reflections, then a softer tail.
  lag = int(ma.SR * (0.007+0.009*c));
  tap = e(0.029);
  roll = tap + 0.8*de.delay(4096, lag, tap) + 0.63*de.delay(4096, 2*lag, tap);
};
hat(seconds, e, f, a, c) = bright(1100, a, metal(f, c)) * e(seconds) * (0.72+0.33*c)
                           + 0.28*noise(1700, f, a)*e(seconds*0.72);
rim(e, f, a, c) = (0.67*sine(f*(510 + 240*a)) + 0.26*sine(f*(995 + 630*a))) * e(0.073)
                    + 0.65*c*noise(450, f, a)*e(0.021);
tom(e, f, a, c) = 0.75*sine(f*(69 + 73*a + 120*c*e(0.10)))*e(0.43)
                    + 0.18*sine(f*(159+112*a))*e(0.17);
ride(e, f, a, c) = 0.48*bright(610,a,metal(f,c))*e(1.65)
                    + 0.25*sine(f*(1287+344*c))*e(0.63)
                    + 0.28*noise(1200,f,a)*e(0.50);

model(0,e,f,a,c) = kick(e,f,a,c);
model(1,e,f,a,c) = snare(e,f,a,c);
model(2,e,f,a,c) = clap(e,f,a,c);
model(3,e,f,a,c) = hat(0.095,e,f,a,c);
model(4,e,f,a,c) = hat(0.56,e,f,a,c);
model(5,e,f,a,c) = rim(e,f,a,c);
model(6,e,f,a,c) = tom(e,f,a,c);
model(7,e,f,a,c) = ride(e,f,a,c);

process = sum(track, 8, sum(slot, 4, voice(track, slot)));
