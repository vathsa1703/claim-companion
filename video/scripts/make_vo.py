import sys, wave
from piper import PiperVoice, SynthesisConfig
out = sys.argv[1]
LINES = [
 ("hook", 5.0, "You paid the hospital bill. Then the claim came back short."),
 ("problem", 5.5, "A date that does not match. A missing prescription. A room above the limit."),
 ("trigger", 5.0, "It starts where you pay. One tap, and only when you say yes."),
 ("ai", 7.5, "The A.I. reads your policy, whatever the wording. Code checks every quote before it is used."),
 ("checklist", 7.5, "It finds the problems before your insurer does. Here, corrected documents lift the score from sixty-two to ninety-two."),
 ("letter", 7.0, "A letter from the insurer? Each deduction is matched to a policy clause, and explained in English, Hindi or Kannada."),
 ("pdf", 6.5, "Then one P.D.F., ready to send: the request letter, and every document attached."),
 ("close", 7.0, "A.I. proposes. Code verifies. Claim Companion, by team Larping Posers."),
]
voice = PiperVoice.load("voice/en_US-ljspeech-high.onnx")
for name, room, text in LINES:
    path = f"{out}/vo-{name}.wav"
    with wave.open(path, "wb") as f:
        voice.synthesize_wav(text, f, syn_config=SynthesisConfig(length_scale=0.93))
    with wave.open(path) as f:
        d = f.getnframes() / f.getframerate()
    print(f"{name:10} {d:5.2f}s of {room}s {'OK' if d < room - 0.4 else 'TOO LONG'}")
