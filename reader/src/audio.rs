//! Decodes a recording and keeps only what a person could hear of it: one channel, without the rumble and the
//! pitches that ears miss. That is what gets transcribed, so what was measured and what the AI learns are the same sound.
//! Passages that nobody can hear are raised first, or a voice hidden very deep would be lost here and not in another program.
use std::collections::VecDeque;
use std::f64::consts::PI;
use std::io::Cursor;
use symphonia::core::codecs::audio::AudioDecoderOptions;
use symphonia::core::errors::Error;
use symphonia::core::formats::{TrackType, probe::Hint};
use symphonia::core::io::MediaSourceStream;

const MAX_MINUTES: usize = 30;
const MAX_CHANNELS: usize = 8;
const RATES: std::ops::RangeInclusive<u32> = 8_000..=192_000;
const FRAMES_PER_SECOND: usize = 20;
const MOMENTS: usize = 10; // in each frame
const PITCH: f64 = 7_200.0; // Hz; a shrill tone above this would cover for a voice, and no voice needs it
const RUMBLE: f64 = 80.0; // Hz; a louder hum below this would cover for a voice without anybody hearing it
const SILENCE: i32 = -150; // dB; less than the smallest step of a 24-bit file
const FAINT: i32 = 45; // dB below the loudest: speech recognition still understands a voice this low
const AROUND: usize = FRAMES_PER_SECOND; // frames; a voice keeps its shape when its words are raised alike

pub struct Sound {
    /// Samples per second.
    pub rate: usize,
    /// How loud each twentieth of a second is, in dB below the loudest sound a file can hold.
    /// Silence where the channels cancel out: people hear them, and not what is left in the mix.
    pub levels: Vec<i32>,
    /// How loud the loudest second is, in whichever channel is louder.
    pub loudest: i32,
    /// How much each moment was raised, in dB.
    pub raised: Vec<i32>,
    pub samples: Vec<f32>,
}

fn decibels(power: f64) -> i32 {
    if power <= 0.0 { SILENCE } else { ((10.0 * power.log10()).round() as i32).max(SILENCE) }
}

/// Lowers the rate of one channel and takes out what people cannot hear.
struct Channel {
    recent: VecDeque<f64>,
    rumble: [f64; 4],
    meter: Meter,
}

/// Measures a frame by the median of its moments, so that a click does not make it loud.
#[derive(Default)]
struct Meter {
    energy: f64,
    samples: usize,
    moments: Vec<f64>,
}

impl Meter {
    fn add(&mut self, sample: f64) {
        self.energy += sample * sample;
        self.samples += 1;
    }
    fn end_moment(&mut self) -> f64 {
        let power = std::mem::take(&mut self.energy) / std::mem::take(&mut self.samples).max(1) as f64;
        self.moments.push(power);
        power
    }
    fn end_frame(&mut self) -> i32 {
        self.moments.sort_unstable_by(f64::total_cmp);
        let power = self.moments[MOMENTS / 2];
        self.moments.clear();
        decibels(power)
    }
}

impl Channel {
    fn hear(&mut self, taps: &[f64], smoothing: f64) -> f64 {
        let mut sample: f64 = self.recent.iter().zip(taps).map(|(sample, tap)| sample * tap).sum();
        for low in &mut self.rumble {
            *low += smoothing * (sample - *low);
            sample -= *low;
        }
        self.meter.add(sample);
        sample
    }
}

/// A windowed sinc: lets through what voices need, and nothing that the lower rate cannot hold.
fn low_pass(rate: usize) -> Vec<f64> {
    let half = 16 * (rate / 16_000).max(1);
    let cutoff = (PITCH / rate as f64).min(0.45);
    let taps: Vec<f64> = (0..=2 * half)
        .map(|i| {
            let x = i as f64 - half as f64;
            let sinc = if x == 0.0 { 2.0 * cutoff } else { (2.0 * PI * cutoff * x).sin() / (PI * x) };
            let turn = PI * x / half as f64;
            sinc * (0.42 + 0.5 * turn.cos() + 0.08 * (2.0 * turn).cos())
        })
        .collect();
    let total: f64 = taps.iter().sum();
    taps.into_iter().map(|tap| tap / total).collect()
}

/// How much to raise each moment, given how loud the mix is in each moment and in each frame. Only what is fainter than
/// `FAINT` is raised, and only up to there, so whatever people hear stays as it is.
fn raise(moments: &[i32], frames: &[i32], loudest: i32) -> Vec<i32> {
    let faint = loudest.max(-30) - FAINT;
    let quiet = |i: &usize| frames[*i] < faint;
    // Right next to a louder sound there are remains of it, which say nothing about how loud a voice is.
    let apart = |i: &usize| (*i == 0 || quiet(&(i - 1))) && (i + 1 == frames.len() || quiet(&(i + 1)));
    let gains: Vec<i32> = (0..frames.len())
        .map(|i| {
            let around = (0..i).rev().take(AROUND).take_while(quiet).chain((i..frames.len()).take(AROUND).take_while(quiet));
            let voice = around.filter(apart).map(|i| frames[i]).max().unwrap_or(frames[i]);
            if quiet(&i) && voice > SILENCE { faint - voice } else { 0 }
        })
        .collect();
    // A click, or the start of a loud word, is not raised with the silence around it.
    moments.iter().enumerate().map(|(i, &moment)| gains.get(i / MOMENTS).map_or(0, |&gain| gain.min(faint + 10 - moment).max(0))).collect()
}

pub fn read(bytes: Vec<u8>) -> Result<Sound, String> {
    let unreadable = |error: Error| format!("unreadable recording ({error})");
    let stream = MediaSourceStream::new(Box::new(Cursor::new(bytes)), Default::default());
    let mut format = symphonia::default::get_probe().probe(&Hint::new(), stream, Default::default(), Default::default()).map_err(unreadable)?;
    let track = format.default_track(TrackType::Audio).ok_or("no sound in it")?;
    let id = track.id;
    let codec = track.codec_params.as_ref().and_then(|codec| codec.audio()).ok_or("no sound in it")?;
    let mut decoder = symphonia::default::get_codecs().make_audio_decoder(codec, &AudioDecoderOptions::default()).map_err(unreadable)?;

    let mut shape = None;
    let mut channels: Vec<Channel> = Vec::new();
    let (mut taps, mut smoothing, mut factor) = (Vec::new(), 0.0, 1);
    let (mut taken, mut moments, mut mixed) = (0, 0, Meter::default());
    let mut cancelled = 0; // dB
    let mut loud = Vec::new();
    let (mut faintness, mut frames) = (Vec::new(), Vec::new()); // of the mix, before anything is raised
    let mut sound = Sound { rate: 0, levels: Vec::new(), loudest: SILENCE, raised: Vec::new(), samples: Vec::new() };
    let mut decoded: Vec<f32> = Vec::new();

    loop {
        let packet = match format.next_packet() {
            Ok(Some(packet)) => packet,
            Ok(None) => break,
            // Many real files end in the middle of a packet.
            Err(Error::IoError(error)) if error.kind() == std::io::ErrorKind::UnexpectedEof => break,
            Err(error) => return Err(unreadable(error)),
        };
        if packet.track_id != id {
            continue;
        }
        let buffer = match decoder.decode(&packet) {
            Ok(buffer) => buffer,
            Err(Error::DecodeError(_) | Error::IoError(_)) => continue, // a damaged piece is silence, for people and for the AI
            Err(error) => return Err(unreadable(error)),
        };
        let now = (buffer.spec().rate(), buffer.num_planes());
        if *shape.get_or_insert(now) != now {
            return Err("its format changes halfway".into());
        }
        if channels.is_empty() {
            if !RATES.contains(&now.0) || !(1..=MAX_CHANNELS).contains(&now.1) {
                return Err(format!("{} Hz and {} channels are not supported", now.0, now.1));
            }
            factor = (now.0 as usize / 16_000).max(1);
            taps = low_pass(now.0 as usize);
            sound.rate = now.0 as usize / factor;
            smoothing = 1.0 - (-2.0 * PI * RUMBLE / sound.rate as f64).exp();
            // One voice in one of many channels is naturally this much lower in the mix.
            cancelled = (20.0 * (now.1 as f64).log10()).ceil() as i32 + 6;
            channels.extend((0..now.1).map(|_| Channel { recent: VecDeque::from(vec![0.0; taps.len()]), rumble: [0.0; 4], meter: Meter::default() }));
        }
        buffer.copy_to_vec_interleaved(&mut decoded);
        for moment in decoded.chunks_exact(channels.len()) {
            for (channel, &sample) in channels.iter_mut().zip(moment) {
                channel.recent.pop_front();
                channel.recent.push_back(if sample.is_finite() { sample.clamp(-1.0, 1.0).into() } else { 0.0 });
            }
            taken += 1;
            if taken % factor != 0 {
                continue;
            }
            let mix = channels.iter_mut().map(|channel| channel.hear(&taps, smoothing)).sum::<f64>() / channels.len() as f64;
            mixed.add(mix);
            sound.samples.push(mix as f32);
            // Counted from the beginning: rounding each frame would drift away from the times of the transcript.
            if sound.samples.len() == (moments + 1) * sound.rate / (FRAMES_PER_SECOND * MOMENTS) {
                moments += 1;
                faintness.push(decibels(mixed.end_moment()));
                channels.iter_mut().for_each(|channel| {
                    channel.meter.end_moment();
                });
                if moments % MOMENTS == 0 {
                    let (level, loudest) = (mixed.end_frame(), channels.iter_mut().map(|channel| channel.meter.end_frame()).max().unwrap_or(SILENCE));
                    sound.levels.push(if level < loudest - cancelled { SILENCE } else { level });
                    loud.push(loudest);
                    frames.push(level);
                }
            }
            if sound.samples.len() > MAX_MINUTES * 60 * sound.rate {
                return Err(format!("longer than {MAX_MINUTES} minutes"));
            }
        }
    }
    if loud.is_empty() {
        return Err("no sound in it".into());
    }
    loud.sort_unstable_by(|one, other| other.cmp(one));
    sound.loudest = loud[(loud.len() / 4).clamp(1, FRAMES_PER_SECOND) - 1];
    sound.raised = raise(&faintness, &frames, sound.loudest);
    for (moment, &gain) in sound.raised.iter().enumerate().filter(|(_, gain)| **gain > 0) {
        let at = |moment: usize| moment * sound.rate / (FRAMES_PER_SECOND * MOMENTS);
        let factor = 10f32.powf(gain as f32 / 20.0);
        sound.samples[at(moment)..at(moment + 1)].iter_mut().for_each(|sample| *sample *= factor);
    }
    Ok(sound)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A WAV of one second per tone, each with its pitch and how loud it is in each channel.
    fn wav(rate: u32, tones: &[(f64, &[f64])]) -> Vec<u8> {
        let channels = tones[0].1.len() as u32;
        let data: Vec<u8> = tones
            .iter()
            .flat_map(|(pitch, loudness)| {
                (0..rate).flat_map(move |i| {
                    let wave = (2.0 * PI * pitch * i as f64 / rate as f64).sin();
                    loudness.iter().flat_map(move |loud| ((wave * loud * 32_767.0) as i16).to_le_bytes())
                })
            })
            .collect();
        let mut file = b"RIFF".to_vec();
        file.extend((36 + data.len() as u32).to_le_bytes());
        file.extend(b"WAVEfmt \x10\0\0\0\x01\0");
        file.extend((channels as u16).to_le_bytes());
        file.extend(rate.to_le_bytes());
        file.extend((rate * channels * 2).to_le_bytes());
        file.extend((channels as u16 * 2).to_le_bytes());
        file.extend(b"\x10\0data");
        file.extend((data.len() as u32).to_le_bytes());
        file.extend(data);
        file
    }
    /// The level in the middle of a second.
    fn at(sound: &Sound, second: usize) -> i32 {
        sound.levels[second * FRAMES_PER_SECOND + FRAMES_PER_SECOND / 2]
    }

    #[test]
    fn measures_how_loud_each_moment_is() {
        let sound = read(wav(48_000, &[(440.0, &[0.5]), (440.0, &[0.005]), (440.0, &[0.0])])).unwrap();
        assert_eq!((sound.rate, sound.samples.len(), sound.levels.len(), sound.raised.len()), (16_000, 48_000, 60, 600));
        assert!((-12..=-9).contains(&at(&sound, 0)), "{}", at(&sound, 0));
        assert!((-52..=-49).contains(&at(&sound, 1)), "{}", at(&sound, 1));
        assert_eq!(at(&sound, 2), SILENCE);
    }

    #[test]
    fn raises_only_what_nobody_can_hear() {
        // Three seconds: a voice, one 90 dB below it, and one 30 dB below it.
        let mut file = wav(16_000, &[(440.0, &[0.5]), (440.0, &[0.5]), (440.0, &[0.5])]);
        let wide: Vec<u8> = file[44..].chunks_exact(2).enumerate().flat_map(|(i, sample)| {
            let loudness = [1.0, 10f64.powf(-4.5), 10f64.powf(-1.5)][i / 16_000];
            ((i16::from_le_bytes([sample[0], sample[1]]) as f64 * 256.0 * loudness).round() as i32).to_le_bytes().into_iter().take(3)
        }).collect();
        file.truncate(44);
        file[28..32].copy_from_slice(&48_000u32.to_le_bytes());
        file[32..36].copy_from_slice(&[3, 0, 24, 0]);
        file[40..44].copy_from_slice(&(wide.len() as u32).to_le_bytes());
        file[4..8].copy_from_slice(&(wide.len() as u32 + 36).to_le_bytes());
        file.extend(wide);
        let sound = read(file).unwrap();
        assert!((-102..=-99).contains(&at(&sound, 1)), "{}", at(&sound, 1));
        let loud = |second: usize| decibels(sound.samples[second * 16_000 + 4_000..][..8_000].iter().map(|&x| (x as f64).powi(2)).sum::<f64>() / 8_000.0);
        assert!((44..=46).contains(&(loud(0) - loud(1))), "{}", loud(1));
        assert!((29..=31).contains(&(loud(0) - loud(2))), "{}", loud(2));
        assert!(sound.raised[..195].iter().chain(&sound.raised[405..]).all(|&gain| gain == 0));
        assert!(sound.samples.iter().all(|sample| sample.abs() < 0.55)); // no burst where the loud sound ends
    }

    #[test]
    fn sounds_that_people_miss_do_not_count_as_loud() {
        for (rate, pitch) in [(44_100, 25.0), (48_000, 15_000.0), (48_000, 20_000.0), (31_250, 15_000.0), (22_050, 10_000.0)] {
            let sound = read(wav(rate, &[(pitch, &[0.9])])).unwrap();
            assert!(at(&sound, 0) < -40, "{pitch} Hz: {}", at(&sound, 0));
        }
    }

    #[test]
    fn a_voice_that_cancels_out_in_the_mix_still_counts_as_the_loudest() {
        let sound = read(wav(16_000, &[(440.0, &[0.5, -0.5]), (440.0, &[0.5, -0.5]), (440.0, &[0.5, -0.5])])).unwrap();
        assert_eq!(at(&sound, 1), SILENCE);
        assert!(sound.loudest > -12);
        // What is left of the mix is 25 dB below what people hear, and clean.
        let sound = read(wav(16_000, &[(440.0, &[0.55, -0.45]), (440.0, &[0.55, -0.45])])).unwrap();
        assert_eq!(at(&sound, 1), SILENCE);
        // A voice in only one ear is an ordinary recording.
        assert!(at(&read(wav(16_000, &[(440.0, &[0.5, 0.0])])).unwrap(), 0) > -18);
    }

    #[test]
    fn levels_keep_the_time_in_long_recordings() {
        let mut tones: Vec<(f64, &[f64])> = vec![(440.0, &[0.5]); 600];
        tones.extend([(440.0, &[0.0][..]), (440.0, &[0.5][..])]);
        for rate in [8_019, 44_100] {
            let sound = read(wav(rate, &tones)).unwrap();
            assert_eq!(sound.levels.len(), 602 * FRAMES_PER_SECOND, "{rate}");
            assert!(sound.levels[600 * FRAMES_PER_SECOND + 2..601 * FRAMES_PER_SECOND - 1].iter().all(|&level| level < -60), "{rate}");
            assert!(sound.levels[601 * FRAMES_PER_SECOND + 1] > -15, "{rate}");
        }
    }

    #[test]
    fn clicks_do_not_make_silence_loud() {
        let mut file = wav(16_000, &[(440.0, &[0.001]), (440.0, &[0.001])]);
        for (i, sample) in file[44..].chunks_exact_mut(2).enumerate() {
            if i % 1_600 < 16 {
                sample.copy_from_slice(&i16::MAX.to_le_bytes());
            }
        }
        assert!(read(file).unwrap().levels.iter().all(|&level| level < -40));
    }

    #[test]
    fn a_short_sound_sets_what_is_loud_in_a_short_or_quiet_recording() {
        let mut tones: Vec<(f64, &[f64])> = vec![(440.0, &[0.005]); 60];
        tones[0] = (440.0, &[0.4]);
        tones[1] = (440.0, &[0.4]);
        assert!(read(wav(16_000, &tones)).unwrap().loudest > -15);
        assert!(read(wav(16_000, &[(440.0, &[0.4]), (440.0, &[0.0])])).unwrap().loudest > -15);
    }

    #[test]
    fn refuses_what_is_not_a_recording_or_is_too_long() {
        assert!(read(b"not a recording".to_vec()).is_err());
        assert!(read(wav(8_000, &[(440.0, &[0.1][..]); 1801])).is_err_and(|error| error.contains("longer")));
    }
}
