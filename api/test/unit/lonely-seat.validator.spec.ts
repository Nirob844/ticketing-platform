import {
  findLonelySeatsInRow,
  validateHoldRules,
} from '../../src/modules/holds/validators/lonely-seat.validator';

describe('Lonely-seat validator (Part A, TC-01..TC-04 & D2)', () => {
  it('TC-01: blocks holding 7 seats (MAX_SEATS_EXCEEDED)', () => {
    const selected = ['A-1', 'A-2', 'A-3', 'A-4', 'A-5', 'A-6', 'A-7'];
    const violations = validateHoldRules(6, selected, [
      {
        rowLabel: 'A',
        seatCount: 10,
        takenSeatNumbers: [],
        selectedSeatNumbers: [1, 2, 3, 4, 5, 6, 7],
      },
    ]);

    expect(violations).toHaveLength(1);
    expect(violations[0].rule_id).toBe('MAX_SEATS_EXCEEDED');
    expect(violations[0].seats).toEqual(selected);
  });

  it('TC-02: C-1..C-4 sold; C-6,C-7 blocked (leaves C-5), C-5,C-6 allowed', () => {
    const blocked = findLonelySeatsInRow({
      rowLabel: 'C',
      seatCount: 12,
      takenSeatNumbers: [1, 2, 3, 4],
      selectedSeatNumbers: [6, 7],
    });
    expect(blocked).toEqual(['C-5']);

    const allowed = findLonelySeatsInRow({
      rowLabel: 'C',
      seatCount: 12,
      takenSeatNumbers: [1, 2, 3, 4],
      selectedSeatNumbers: [5, 6],
    });
    expect(allowed).toEqual([]);
  });

  it('TC-03: D-2, D-3, D-5 blocked listing BOTH D-1 and D-4', () => {
    const lonely = findLonelySeatsInRow({
      rowLabel: 'D',
      seatCount: 12,
      takenSeatNumbers: [],
      selectedSeatNumbers: [2, 3, 5],
    });
    expect(lonely).toEqual(['D-1', 'D-4']);
  });

  it('TC-04: F-1 and F-3 sold; selecting already-lonely F-2 is allowed', () => {
    const lonely = findLonelySeatsInRow({
      rowLabel: 'F',
      seatCount: 12,
      takenSeatNumbers: [1, 3],
      selectedSeatNumbers: [2],
    });
    expect(lonely).toEqual([]);
  });

  it('returns multiple rule violations at once when BOTH max seats and lonely seat fail', () => {
    const selected = ['A-2', 'A-3', 'A-4', 'A-5', 'A-6', 'A-7', 'A-8'];
    const violations = validateHoldRules(6, selected, [
      {
        rowLabel: 'A',
        seatCount: 10,
        takenSeatNumbers: [],
        selectedSeatNumbers: [2, 3, 4, 5, 6, 7, 8],
      },
    ]);

    expect(violations.map((v) => v.rule_id)).toEqual(['MAX_SEATS_EXCEEDED', 'NO_LONELY_SEAT']);
    expect(violations[1].seats).toEqual(['A-1']);
  });

  it('D2: allows picking 1 seat ONLY when the entire row has strictly 2 adjacent free seats left', () => {
    // Only E-5 and E-6 free in the entire row -> allowed!
    const allowedLastTwo = findLonelySeatsInRow({
      rowLabel: 'E',
      seatCount: 12,
      takenSeatNumbers: [1, 2, 3, 4, 7, 8, 9, 10, 11, 12],
      selectedSeatNumbers: [5],
    });
    expect(allowedLastTwo).toEqual([]);

    // Two 2-seat gaps (4 free seats total) -> D2 MUST NOT apply -> blocked!
    const blockedMidGap = findLonelySeatsInRow({
      rowLabel: 'E',
      seatCount: 12,
      takenSeatNumbers: [1, 4, 5, 6, 7, 8, 11, 12],
      selectedSeatNumbers: [2],
    });
    expect(blockedMidGap).toEqual(['E-3']);

    // 2 non-adjacent free seats -> already lonely, allowed
    const alreadyLonely = findLonelySeatsInRow({
      rowLabel: 'E',
      seatCount: 12,
      takenSeatNumbers: [1, 3, 4, 5, 6, 7, 8, 9, 10, 12],
      selectedSeatNumbers: [2],
    });
    expect(alreadyLonely).toEqual([]);
  });
});

