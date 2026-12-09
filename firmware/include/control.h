#pragma once

#include "types.h"

void controlInit(IncubatorState& state);
void controlApplyCommand(IncubatorState& state, const IncubatorCommand& cmd);
void controlStep(IncubatorState& state);