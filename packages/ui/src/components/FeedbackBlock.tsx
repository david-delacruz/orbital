import { useEffect, useRef, useState } from 'react';
import { FEEDBACK_NOTE_MAX, type FeedbackRating } from '@orbital/core/verdict';
import { FEEDBACK_EXPORT_URL, fetchFeedbackFor, sendFeedback } from '../api-client.js';
import './feedback-block.css';

const RATINGS: { value: FeedbackRating; label: string }[] = [
  { value: 'useful', label: 'Useful' },
  { value: 'not-useful', label: 'Not useful' },
  { value: 'wrong', label: 'Wrong' },
];

/** Beta feedback on one verdict (ADR 0019): a rating and an optional note, stored in this cluster. Nothing is sent to
 *  the Orbital team; "Download all feedback" gives the tester a file to send themselves. */
export function FeedbackBlock({ verdictId }: { verdictId: string }) {
  const [current, setCurrent] = useState<FeedbackRating | undefined>();
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | undefined>();
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    void fetchFeedbackFor(verdictId).then((e) => {
      if (!mounted.current || !e) return;
      setCurrent(e.rating);
      setNote(e.note ?? '');
    });
    return () => {
      mounted.current = false;
    };
  }, [verdictId]);

  const rate = async (rating: FeedbackRating) => {
    setSaving(true);
    setMessage(undefined);
    const result = await sendFeedback(verdictId, rating, note);
    if (!mounted.current) return;
    setSaving(false);
    if (result.ok) {
      setCurrent(rating);
      setMessage({ text: 'Thanks. Saved in this cluster; download all feedback to send it to the Orbital team.', error: false });
    } else {
      setMessage({ text: result.message, error: true });
    }
  };

  return (
    <section aria-label="feedback" className="verdict-detail__section feedback-block">
      <div className="verdict-detail__section-header">
        <span className="verdict-detail__section-label">WAS THIS VERDICT RIGHT?</span>
        <a className="feedback-block__export" href={FEEDBACK_EXPORT_URL} download="orbital-feedback.json">
          Download all feedback
        </a>
      </div>
      <textarea
        className="feedback-block__note"
        aria-label="feedback note"
        placeholder="Optional: what was wrong or missing (no secrets, please)"
        maxLength={FEEDBACK_NOTE_MAX}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        rows={2}
      />
      <div className="feedback-block__actions">
        {RATINGS.map((r) => (
          <button
            key={r.value}
            type="button"
            className={'ov-btn feedback-block__btn' + (current === r.value ? ' feedback-block__btn--active' : '')}
            aria-pressed={current === r.value}
            disabled={saving}
            onClick={() => void rate(r.value)}
          >
            {r.label}
          </button>
        ))}
        {message ? (
          <span role={message.error ? 'alert' : 'status'} className={'feedback-block__msg' + (message.error ? ' feedback-block__msg--error' : '')}>
            {message.text}
          </span>
        ) : null}
      </div>
    </section>
  );
}
