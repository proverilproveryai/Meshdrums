declare name "meshdrums";
import("stdfaust.lib");

// The controls are normalized. Their physical ranges are also used in the UI.
hpf = hslider("hpf", 0, 0, 1, 0.001) : si.smooth(ba.tau2pole(0.008));
lpf = hslider("lpf", 1, 0, 1, 0.001) : si.smooth(ba.tau2pole(0.008));
drive = hslider("drive", 0, 0, 1, 0.001) : si.smooth(ba.tau2pole(0.008));
dist = hslider("dist", 0, 0, 1, 0.001) : si.smooth(ba.tau2pole(0.008));

overdrive(x) = x * (1-drive) + drive * ma.tanh(x * (1 + 11*drive));
distortion(x) = x * (1-dist) + dist * min(0.75, max(-0.75, x * (1 + 23*dist)));

process = fi.highpass(2, 20*pow(90,hpf))
        : fi.lowpass(2, min(ma.SR*0.42, 250*pow(72,lpf)))
        : overdrive : distortion;
