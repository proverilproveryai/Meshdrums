declare name "post";
import("stdfaust.lib");

smooth = si.smooth(ba.tau2pole(0.008));
mix = hslider("shimmerMix", 0, 0, 1, 0.001) : smooth;
feedback = hslider("shimmerFeedback", 0.35, 0, 1, 0.001) : smooth;
compMix = hslider("compMix", 0, 0, 1, 1) : smooth;
threshold = hslider("threshold", 0.625, 0, 1, 0.001) : smooth : *(48) : -(48);
ratio = hslider("ratio", 0.158, 0, 1, 0.001) : smooth : *(19) : +(1);
attack = 0.001*pow(100, hslider("attack", 0.5, 0, 1, 0.001) : smooth);
release = 0.02*pow(64, hslider("release", 0.5, 0, 1, 0.001) : smooth);

// Adapted from Minichord-web. Pitch shifting is confined to the feedback loop.
room(l, r) = re.zita_rev1_stereo(60, 220, 5300, 3.2, 2.1, 96000, l, r);
octave = fi.highpass(2, 160) : fi.lowpass(2, 5600)
       : ef.transpose(2048, 1024, 12) : fi.lowpass(2, 6800)
       : *(0.5 * feedback);
shimmer = ((si.bus(2), si.bus(2) :> si.bus(2)) : room) ~ (ro.cross(2) : par(i, 2, octave));
addShimmer = si.bus(2) <: (si.bus(2), (shimmer : par(i, 2, *(0.6 * mix)))) :> si.bus(2);

compression(left, right) = left * gain, right * gain
with {
  level = max(abs(left), abs(right)) : an.amp_follower_ar(attack, release);
  excess = max(0, 20*log10(max(level, 0.000001)) - threshold);
  wetGain = pow(10, -excess * (1 - 1/ratio) / 20);
  gain = 1 + compMix * (wetGain - 1);
};

limit(x) = ma.signum(x) * (min(abs(x), 0.8) + 0.18 * ma.tanh(max(0, abs(x)-0.8)/0.18));
process = addShimmer : compression : par(i, 2, limit);
