import { chooseMove } from '/shared/ai.js';

onmessage = ({ data }) => postMessage({ ver: data.ver, i: chooseMove(data) });
